import { canAssist, droppedAddress, isTemporaryPage, localFile, parsePlayer } from '../shared/addresses'
import { isWebStore, storeDetailId } from '../shared/webstore'
import { ExtensionManager } from './extensions/manager'
import type { BrowserTab, TabHost } from './extensions/runtime'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dialog, Menu, session, WebContentsView } from 'electron'
import type { BrowserWindow, MenuItemConstructorOptions, Session, WebContents } from 'electron'
import { pageTitles, type ManagementPage } from '../shared/browser-extra'
import type { AgentActivity, AgentTarget, BrowserAction, BrowserState, LoginChange, Page, Rect, Site, Tab, TabGroup, TimelineStep } from '../shared/types'
import { bindPlayer } from './player'
import { downloadInvoice, Downloads } from './browser-downloads'
import type { Providers } from './providers'
import { Translations } from './translation'
import { PageTranslator } from './page-translation'
import { SitePrivacy } from './site-privacy'
import { LoginAccounts } from './login-accounts'
import { bindHttpAuth } from './http-auth'
import { readPage } from './browser-page'
import { pickBlock } from './block-picker'
import { canPickElements, isLocalProject, MAX_SELECTED_ELEMENTS, type ElementSelection, type RegionId } from '../shared/element-selection'
import { httpUrl, isSource, newTab, pageUrl, restoreTabs, saveTabs, urlTitle, webPageUrl, webPartition } from './browser-store'

// 只有真实浏览上下文可以访问临时地址，地址栏、会话恢复和 AI 导航仍走各自的校验。
function liveUrl(raw: string) {
  return isTemporaryPage(raw) ? webPageUrl(raw) : pageUrl(raw)
}

interface Popup {
  contents: WebContents
  openerId: string
}

interface Entry {
  tab: Tab
  view?: WebContentsView
  httpAuth?: ReturnType<typeof bindHttpAuth>
  translator?: PageTranslator
  consoleCounts?: { warnings: number; errors: number }
  lastUsed: number
  partition: string
  agent?: string // 本轮新建、结束时可回收
  activity?: AgentActivity
  lockedBy?: string // 当前任务独占，接手保留与操作锁相互独立
  fixedViewport?: boolean // 本轮任务通过 resize 或 emulate 指定了视口
  /**
   * 文档代号：跨文档导航（含刷新）才换，同文档路由变化不换。
   * Agent 用它确认「还是我发起任务时的那一份文档」，ref 也只在这份文档里有效。
   */
  doc: string
  disposePlayer?: () => void
  pending?: boolean
  find?: number
}

// Sessions outlive individual windows. Install policies once per partition,
// before any WebContents can start loading a remote document.
const configured = new WeakSet<Session>()

function partition(name: string): Session {
  const ses = session.fromPartition(name)
  if (!configured.has(ses)) {
    if (name === webPartition) {
      // Electron 会把中文应用名放进 UA，网页直接用 btoa 编码时会抛错。
      // 首次创建普通标签前统一为 Chromium 的简化 UA，沿用当前平台和内核主版本。
      const original = ses.getUserAgent()
      const ua = original.replace(
        /\(KHTML, like Gecko\) (?:\S+\/\S+ )?Chrome\/(\d+)(?:\.\d+){3} Electron\/\S+(?= Safari\/)/,
        '(KHTML, like Gecko) Chrome/$1.0.0.0'
      )
      if (ua !== original) ses.setUserAgent(ua)
    }
    ses.setPermissionCheckHandler(() => false)
    ses.setPermissionRequestHandler((_wc, _permission, respond) => respond(false))
    ses.setDevicePermissionHandler(() => false)
    ses.setDisplayMediaRequestHandler((_request, respond) => respond(null))
    configured.add(ses)
  }
  return ses
}

/** 静音按站点（origin）生效：源代码页取内层地址，非 http(s) 不参与。 */
function site(url: string): string {
  const inner = isSource(url) ? url.slice('view-source:'.length) : url
  const parsed = URL.parse(inner)
  return parsed && /^https?:$/.test(parsed.protocol) ? parsed.origin : ''
}

export class Browser {
  readonly extensions?: ExtensionManager
  readonly ready: Promise<void>
  private readonly file: string
  private readonly groups: Map<string, TabGroup>
  private readonly deferredClose = new Set<string>()
  private readonly runs = new Map<string, { group: TabGroup; partition: string; handoff?: string }>()
  private readonly entries: Entry[]
  private closed: { tab: Tab; index: number }[] = []
  private readonly sessions = new Map<string, { ses: Session; detach: () => void }>()
  private cleaning?: Promise<void>
  private readonly muted = new Set<string>()
  private readonly downloads: Downloads
  private readonly privacy: SitePrivacy
  private readonly accounts: LoginAccounts
  private readonly translations: Translations
  private readonly limit: number
  private serial = 0
  private active: Entry
  private attached?: WebContentsView
  private picker?: AbortController
  private get visible() { return this.active.lockedBy ? undefined : this.attached }
  private area: Rect | null = null
  private timer?: NodeJS.Timeout
  private disposed = false
  private shutdown?: Promise<void>

  constructor(
    private readonly win: BrowserWindow,
    private readonly directory: string,
    private readonly bindShortcuts: (wc: WebContents) => void,
    extensionPreload?: string,
    providers?: Providers
  ) {
    this.file = join(directory, 'tabs.json')
    this.translations = new Translations(directory, providers)
    this.privacy = new SitePrivacy(directory)
    this.accounts = new LoginAccounts(win, directory)
    this.downloads = new Downloads(join(directory, 'downloads'), () => {
      for (const id of this.deferredClose) {
        if (this.entries.some(e => e.tab.groupId === id && this.isDownloading(e))) continue
        this.deferredClose.delete(id)
        this.closeWhere(e => e.tab.groupId === id, false)
      }
      this.releaseIdleSessions()
      this.send('state', this.state())
    })
    const saved = restoreTabs(this.file)
    const limit = Number(process.env.CHENGZI_MAX_TABS)
    this.limit = Number.isSafeInteger(limit) && limit > 0 ? limit : 16
    this.groups = saved.groups
    if (saved.unclean) {
      this.win.once('ready-to-show', () => {
        void dialog.showMessageBox(this.win, { message: '上次浏览器未正常退出，如网站登录失效，请重新登录。' })
      })
    }
    this.entries = saved.tabs.map(tab => this.entry(tab))
    for (const entry of this.entries) {
      const key = site(entry.tab.url)
      if (key && entry.tab.muted) this.muted.add(key)
    }
    this.active = this.entries.find(e => e.tab.id === saved.active)!
    // 升级时可能一次恢复多批标签，保留原有页面，新增标签时再执行容量限制。
    if (extensionPreload) {
      this.extensions = new ExtensionManager(win, this.sessionFor(webPartition), directory, extensionPreload, this.extensionHost(), () => {
        for (const entry of this.entries) this.syncStore(entry)
      })
      // Restore content scripts before starting the first navigation.
      this.ready = this.extensions.restore().then(() => this.activate(this.active))
    } else {
      this.activate(this.active)
      this.ready = Promise.resolve()
    }
  }

  private syncStore(entry: Entry) {
    const wc = entry.view?.webContents
    if (!this.extensions || this.disposed || entry.partition !== webPartition || !wc || wc.isDestroyed()) return
    const url = URL.parse(wc.getURL())
    if (url && isWebStore(url)) wc.send('store:state', this.extensions.storeState(storeDetailId(url.href)))
  }

  private extensionHost(): TabHost {
    const available = (entry: Entry) => !this.disposed && !this.cleaning && !entry.lockedBy && !entry.agent &&
      entry.partition === webPartition && entry.view && !entry.view.webContents.isDestroyed() && httpUrl(entry.tab.url)
    const tabs = (): BrowserTab[] => this.entries.filter(available).map((entry, index) => ({
      id: entry.view!.webContents.id, active: entry === this.active, index, documentId: entry.doc,
      muted: entry.view!.webContents.isAudioMuted(), audible: entry.view!.webContents.isCurrentlyAudible(),
      title: entry.tab.title, url: entry.tab.url, status: entry.tab.loading ? 'loading' : 'complete'
    }))
    const entryFor = (id: number) => {
      const entry = this.entries.find(e => available(e) && e.view!.webContents.id === id)
      if (!entry) throw new Error('该标签不可用')
      return entry
    }
    return {
      tabs,
      create: (url, active) => {
        if (this.disposed || this.cleaning || !httpUrl(url) || this.entries.length >= this.limit) {
          throw new Error('无法新建标签，请检查地址和标签数量')
        }
        const tab = newTab(url)
        this.insert(tab, this.entries.length, !active)
        const entry = this.entries.find(e => e.tab === tab)!
        return tabs().find(t => t.id === entry.view!.webContents.id)!
      },
      update: (id, url, active, muted) => {
        const entry = entryFor(id)
        if (url && httpUrl(url)) this.load(entry, url)
        if (typeof muted === 'boolean') {
          entry.view!.webContents.setAudioMuted(muted)
          entry.tab.muted = muted
          this.publish()
        }
        if (active) this.activate(entry)
        return tabs().find(t => t.id === id)!
      },
      close: id => {
        const entry = entryFor(id)
        if (this.isDownloading(entry)) throw new Error('标签正在下载')
        this.close(this.entries.indexOf(entry))
      }
    }
  }

  private save(cleanShutdown = false) {
    saveTabs(this.file, {
      groups: [...this.groups.values()], active: this.active.tab.id,
      tabs: this.entries.filter(e => !e.agent && e.partition === webPartition && !isTemporaryPage(e.tab.url)).map(e => e.tab)
    }, cleanShutdown)
  }

  private siteOrigin() {
    const { tab, partition, lockedBy, agent, pending, view } = this.active
    if (partition !== webPartition || lockedBy || agent || pending || tab.error || !view ||
      view.webContents.isDestroyed() || !httpUrl(tab.url) || view.webContents.getURL() !== tab.url) return
    const origin = new URL(tab.url).origin
    return view.webContents.mainFrame.origin === origin ? origin : undefined
  }

  state(): BrowserState {
    return {
      privacy: this.privacy.settings,
      siteOrigin: this.siteOrigin(),
      httpAuth: this.active.httpAuth?.prompt,
      translation: this.translations.settings,
      groups: [...this.groups.values()].map(g => ({ ...g })),
      tabs: this.entries.map(e => ({
        ...e.tab, translation: e.translator?.state, documentId: e.doc, locked: !!e.lockedBy, activity: e.activity,
        zoom: e === this.active && e.view && !e.view.webContents.isDestroyed()
          ? Math.round(e.view.webContents.getZoomFactor() * 100) : undefined
      })),
      active: this.active.tab.id,
      closed: this.closed.filter(s => s.tab.url)
        .reverse().slice(0, 5).map(s => ({ ...s.tab })),
      downloads: this.downloads.state()
    }
  }

  async act(action: BrowserAction): Promise<void> {
    if (this.disposed) return
    if (this.cleaning) throw new Error('正在清理网站数据，请稍后重试')
    const entry = this.active
    const wc = entry.view?.webContents
    const target = 'id' in action && action.id ? this.entries.find(e => e.tab.id === action.id) : entry
    if (target?.lockedBy && ['navigate', 'back', 'forward', 'reload', 'stop', 'find', 'zoom', 'close', 'mute', 'duplicate'].includes(action.type)) {
      throw new Error('AI 正在操作此标签，任务结束后自动解锁')
    }
    if (['navigate', 'back', 'forward', 'reload', 'stop', 'find', 'zoom'].includes(action.type)) {
      entry.lastUsed = this.serial++
    }
    switch (action.type) {
      case 'http-auth':
        entry.httpAuth?.respond(action.requestId, action.credentials)
        this.publish()
        return
      case 'translation-settings':
        this.translations.save(action)
        for (const item of this.entries) {
          if (item.translator?.state) item.translator.initialize()
        }
        this.send('state', this.state())
        return
      case 'translate':
        if (entry.doc !== action.documentId || !entry.translator?.change(action.mode)) {
          throw new Error('网页已切换，请重试')
        }
        return
      case 'remember-history':
        this.privacy.rememberHistory(action.enabled)
        this.publish()
        return
      case 'reset-permissions':
        this.privacy.reset(action.origin)
        this.publish()
        return
      case 'site-permission':
      case 'clear-origin':
        if (!action.origin || action.origin !== this.siteOrigin() || action.documentId !== entry.doc) {
          throw new Error('网页已切换，请重试')
        }
        if (action.type === 'site-permission') {
          this.privacy.change(action.origin, action.permission, action.enabled)
          this.publish()
          return
        }
        // fall through
      case 'clear-browsing-data':
        if (action.confirmed !== true) throw new Error('请先确认操作')
        if (this.runs.size || this.downloads.busy()) throw new Error('请先结束 AI 任务和下载')
        if (action.type === 'clear-browsing-data') {
          if (action.data === 'passwords') return this.accounts.clear()
          if (action.data === 'cache') return this.sessionFor(webPartition).clearCache()
          if (action.data !== 'storage') throw new Error('未知的数据类型')
        }
        this.cleaning = this.clearSiteData(action.type === 'clear-origin' ? action.origin : undefined)
        try { await this.cleaning } finally {
          this.cleaning = undefined
          if (!this.disposed) this.activate(this.active)
        }
        break
      case 'group-tab':
      case 'ungroup-tab':
        if (!target || target.lockedBy) throw new Error('标签已关闭或正在使用')
        this.groupTab(target, action.type === 'group-tab' ? action.groupId ?? '' : undefined)
        break
      case 'close-group':
        if (!this.groups.has(action.groupId)) throw new Error('标签页组已关闭')
        if (this.entries.some(e => e.tab.groupId === action.groupId && e.lockedBy)) {
          throw new Error('请先结束组内的 AI 任务')
        }
        this.closeWhere(e => e.tab.groupId === action.groupId)
        break
      case 'clear-history':
        this.closed = []
        this.publish()
        break
      case 'download':
        this.downloads.act(action)
        break
      case 'clear-downloads':
        this.downloads.forget()
        this.publish()
        break
      case 'manage': {
        const { page } = action
        if (typeof page !== 'string' || !Object.hasOwn(pageTitles, page)) throw new Error('未知的内部页面')
        this.showPage(page)
        break
      }
      case 'open':
        this.open(action.url ?? '', false, action.after)
        break
      case 'navigate': {
        const url = pageUrl(action.url)
        if (!url) throw new Error('不支持的网页、本地文件或播放器地址')
        this.load(entry, url)
        break
      }
      case 'switch': {
        const target = this.entries.find(e => e.tab.id === action.id)
        if (target) {
          this.activate(target)
        }
        break
      }
      case 'close': {
        const index = this.entries.findIndex(e => e.tab.id === action.id)
        if (index >= 0) this.close(index)
        break
      }
      case 'restore-tab':
      case 'restore': {
        const index = action.type === 'restore-tab' ?
          this.closed.findIndex(s => s.tab.id === action.id) : this.closed.length - 1
        const saved = this.closed[index]
        if (saved) {
          this.evictionCandidate()
          this.closed.splice(index, 1)
          this.insert(saved.tab, saved.index)
        }
        break
      }
      case 'move': {
        const to = this.entries[action.index]
        if (!target || !to || target === to) return
        // 组内可排序，跨组拖动时整体移动，避免把手动页夹进 AI 组。
        const together = target.tab.groupId && target.tab.groupId !== to.tab.groupId
        const moving = together ? this.entries.filter(e => e.tab.groupId === target.tab.groupId) : [target]
        const right = this.entries.indexOf(target) < action.index
        for (const item of moving) this.entries.splice(this.entries.indexOf(item), 1)
        const index = this.entries.indexOf(to) + Number(right)
        this.entries.splice(target.tab.groupId === to.tab.groupId ? index : this.boundary(index, right), 0, ...moving)
        this.publish()
        break
      }
      case 'back':
        if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
        break
      case 'forward':
        if (wc?.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
        break
      case 'reload': {
        const target = action.id ? this.entries.find(e => e.tab.id === action.id) : entry
        if (!target) throw new Error('标签已关闭')
        const targetWc = target.view?.webContents
        if (target.tab.url && (target.tab.error || !targetWc)) this.load(target, target.tab.url)
        else targetWc?.reload()
        break
      }
      case 'duplicate': {
        const target = this.entries.find(e => e.tab.id === action.id)
        if (!target) throw new Error('标签已关闭')
        if (isTemporaryPage(target.tab.url)) throw new Error('临时页面无法复制')
        this.insert(newTab(target.tab.url), this.entries.indexOf(target) + 1, false, undefined, target.partition)
        break
      }
      case 'mute':
        this.setMute(action.id, action.muted === true)
        break
      case 'close-others': {
        const target = this.entries.find(e => e.tab.id === action.id)
        if (!target) throw new Error('标签已关闭')
        this.closeWhere(item => item !== target)
        if (this.entries.includes(target)) this.activate(target)
        break
      }
      case 'close-right': {
        const index = this.entries.findIndex(e => e.tab.id === action.id)
        if (index < 0) throw new Error('标签已关闭')
        this.closeWhere((_, i) => i > index)
        break
      }
      case 'close-left': {
        const index = this.entries.findIndex(e => e.tab.id === action.id)
        if (index < 0) throw new Error('标签已关闭')
        this.closeWhere((_, i) => i < index)
        break
      }
      case 'stop':
        wc?.stop()
        break
      case 'find':
        if (!wc || entry.tab.error) return
        if (!action.text) {
          entry.find = undefined
          wc.stopFindInPage('clearSelection')
          this.send('found', { index: 0, count: 0 })
        } else {
          entry.find = wc.findInPage(action.text.slice(0, 4096), {
            forward: !action.backwards, findNext: !action.next
          })
        }
        break
      case 'zoom':
        if (!wc || !Number.isFinite(action.delta)) return
        wc.setZoomFactor(action.delta === 0 ? 1 :
          Math.min(5, Math.max(0.25, wc.getZoomFactor() + Math.sign(action.delta) * 0.1)))
        this.send('state', this.state())
        break
    }
  }

  /** 右键「查看源代码」：在新标签打开当前页的 view-source 视图（Chromium 自带渲染）。 */
  viewSource(): void {
    if (this.disposed) return
    const { tab } = this.active
    if (!tab.url || tab.error) throw new Error('请先打开网页')
    if (isSource(tab.url) || parsePlayer(tab.url) || isTemporaryPage(tab.url)) return
    this.open(`view-source:${tab.url}`)
  }

  /** 右键「打印」：调系统打印对话框；取消打印不算错误。 */
  printPage(): void {
    if (this.disposed) return
    const { tab, view } = this.active
    const wc = view?.webContents
    if (!wc || wc.isDestroyed() || !tab.url || tab.error) throw new Error('请先打开网页')
    wc.print({ printBackground: true }, (success, reason) => {
      if (!success && reason && !/cancel/i.test(reason)) {
        void dialog.showMessageBox(this.win, { message: `打印失败：${reason}` })
      }
    })
  }

  /** F12 打开开发者工具，右键「检查」还会定位到点击的元素。 */
  inspect(point?: { x: number; y: number }): void {
    const { tab } = this.active
    const wc = this.visible?.webContents
    if (this.disposed || !wc || wc.isDestroyed() || isSource(tab.url) || parsePlayer(tab.url)) return
    if (point) wc.inspectElement(Math.round(point.x), Math.round(point.y))
    else wc.openDevTools()
  }

  // The native view sits above the shell. Keep a transient backdrop while a
  // toolbar popup covers it, never returning a frame from a different document.
  async preview(id: string) {
    const { tab, view, doc } = this.active
    if (!view || view !== this.attached || tab.id !== id || view.webContents.isDestroyed()) return ''
    // 源代码页没有可捕获的合成帧，直接退回无背景。
    if (isSource(tab.url)) return ''
    // A hidden or newly attached view may not have a composited frame yet.
    const frame = await view.webContents.capturePage(undefined, { stayHidden: true }).catch(() => null)
    if (!frame || view !== this.active.view || this.active.doc !== doc || frame.isEmpty()) return ''
    // 限制连续预览的编码和 IPC 开销，保留普通工具栏截图的原始分辨率。
    const preview = this.active.lockedBy && frame.getSize().width > 1920 ? frame.resize({ width: 1920 }) : frame
    return `data:image/jpeg;base64,${preview.toJPEG(this.active.lockedBy ? 82 : 90).toString('base64')}`
  }

  async pickBlock(id: string | null, existing: RegionId[] = []): Promise<ElementSelection | null> {
    this.picker?.abort()
    if (id === null) return null
    const { wc, ready, visible, active, url, doc } = this.agentTarget(id)
    if (!wc || !active || !visible || !ready || !canPickElements(url)) {
      throw new Error('请在加载完成的网页或本地 HTML 中指定元素')
    }
    const controller = this.picker = new AbortController()
    try {
      if (existing.length >= MAX_SELECTED_ELEMENTS) throw new Error('选区数量已达上限')
      const ids = Array.from({ length: MAX_SELECTED_ELEMENTS - existing.length }, () => randomUUID())
      const regions = await pickBlock(wc, url, controller.signal, isLocalProject(url), existing, ids)
      if (controller.signal.aborted) return null
      this.win.webContents.focus()
      if (!regions?.length || this.active.doc !== doc || this.active.tab.url !== url || wc.getURL() !== url) return null
      return { tabId: id, documentId: doc, url, regions }
    } finally {
      if (this.picker === controller) this.picker = undefined
    }
  }

  async taskPreview(id: string) {
    const entry = this.active
    const { doc, lockedBy } = entry
    if (!lockedBy || entry.tab.id !== id || entry.pending || entry.tab.error || !entry.view) return {}
    // 切走时 Chromium 可能丢弃尚未合成的帧，避免卡住本次预览。
    let timer: NodeJS.Timeout | undefined
    const image = await Promise.race([
      this.preview(id), new Promise<string>(resolve => { timer = setTimeout(() => resolve(''), 1000) })
    ]).finally(() => clearTimeout(timer))
    if (entry !== this.active || entry.doc !== doc || entry.lockedBy !== lockedBy) return {}
    // 离屏页面可能没有合成帧，退回到只读正文，避免把原生网页放回前台。
    const text = image ? undefined : await this.read(id, doc).then(page => page.text.slice(0, 4000)).catch(() => '')
    if (entry !== this.active || entry.doc !== doc || entry.lockedBy !== lockedBy) return {}
    return { image, text }
  }

  bounds(rect: Rect | null): void {
    if (this.disposed || this.win.isDestroyed()) return
    this.area = null
    if (rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) {
      const [width, height] = this.win.getContentSize()
      const x = Math.max(0, Math.round(rect.x))
      const y = Math.max(0, Math.round(rect.y))
      const right = Math.min(width, Math.round(rect.x + rect.width))
      const bottom = Math.min(height, Math.round(rect.y + rect.height))
      if (right > x && bottom > y) this.area = { x, y, width: right - x, height: bottom - y }
    }
    this.layout()
  }

  /**
   * Agent 的目标只由它自己持有的标签 id 解析，跟窗口当前激活哪个标签无关：
   * 用户切标签不该让任务失效，agent 也不该在用户切走之后突然操作到别的页面上。
   * 文档身份用 `doc` 表示——跨文档导航（含刷新、进程崩溃后重建）才换，
   * 页面内的路由变化不换，因为 ref 是绑在文档上的，不是绑在 URL 上的。
   */
  agentTarget(id: string) {
    const entry = this.entries.find(item => item.tab.id === id)
    if (this.disposed || !entry || this.cleaning) {
      throw new Error('目标标签已关闭，请在目标页面重新发起任务')
    }
    const { tab, doc, view, consoleCounts } = entry
    const wc = view?.webContents
    return {
      id, doc, url: tab.url, title: tab.title, page: tab.page, wc,
      back: tab.back, forward: tab.forward,
      active: entry === this.active,
      visible: !!view && view === this.visible,
      consoleCounts: { ...consoleCounts },
      ready: !!wc && !wc.isDestroyed() && !tab.error && !tab.loading && !wc.isLoadingMainFrame() &&
        wc.getURL() === tab.url && canAssist(tab.url)
    }
  }

  private prepareTaskView(view: WebContentsView) {
    // 从未切到前台的网页还没有视口，控件检测会误判所有元素都在屏幕外。
    const bounds = view.getBounds()
    if (!bounds.width || !bounds.height) {
      const [width, height] = this.win.getContentSize()
      view.setBounds({ x: 0, y: 0, width: this.area?.width ?? width, height: this.area?.height ?? height })
    }
    view.webContents.setBackgroundThrottling(false)
  }

  // 任务视图始终离屏。选中锁定标签时，渲染层只能得到只读预览。
  lockAgentTab(run: string, id: string) {
    const entry = this.entries.find(e => e.tab.id === id)
    if (!entry || !this.runs.has(run) || this.disposed || this.cleaning) throw new Error('任务标签不可用')
    if (entry.lockedBy === run) return
    if (entry.lockedBy) throw new Error('标签正在被其他会话使用，请稍后重试')
    if (entry.tab.groupId) this.deferredClose.delete(entry.tab.groupId)
    entry.translator?.change('original')
    entry.httpAuth?.cancel()
    entry.lockedBy = run
    if (!entry.view && entry.tab.url && !entry.tab.error) this.load(entry, entry.tab.url)
    else {
      if (entry.view) this.prepareTaskView(entry.view)
      this.publish()
    }
  }

  // 只广播真实工具步骤的展示字段，参数、表单值和执行结果不进入标签状态。
  agentStep(runId: string, id: string, { id: stepId, title, status, started }: TimelineStep, effect?: AgentActivity['effect']) {
    const entry = this.entries.find(e => e.tab.id === id && e.lockedBy === runId)
    if (!entry) return
    if (status === 'running') {
      for (const other of this.entries) {
        if (other.activity?.runId === runId) delete other.activity
      }
      entry.activity = { runId, id: stepId, title, status, started, effect }
    } else if (entry.activity?.id === stepId) {
      entry.activity.status = status
    } else return
    this.send('state', this.state())
  }

  agentHighlight(runId: string, id: string, doc: string, target: AgentTarget) {
    const entry = this.entries.find(e => e.tab.id === id && e.lockedBy === runId)
    if (!entry?.activity || entry.doc !== doc || entry.activity.status !== 'running') return
    entry.activity.target = target
    this.send('state', this.state())
  }

  agentResize(id: string, width: number, height: number) {
    const entry = this.entries.find(e => e.tab.id === id)
    if (!entry?.view || !entry.lockedBy) throw new Error('任务标签不可用')
    entry.view.setBounds({ x: -width - 1, y: 0, width, height })
    entry.fixedViewport = true
    return { requested: { width, height }, content: entry.view.getBounds() }
  }

  // run 只持有本轮操作锁，标签页组则跨轮次绑定到同一会话。
  beginAgentRun(run: string, sessionId: string, title: string, taskId?: string) {
    if (this.disposed || this.cleaning) throw new Error('浏览器暂不可用')
    const group = this.groups.get(sessionId) ?? {
      id: sessionId, title: title.replace(/\s+/g, ' ').trim().slice(0, 32), ai: true, taskId
    }
    if (!group.ai) throw new Error('会话标识冲突')
    const retained = this.entries.find(e => e.tab.groupId === sessionId)
    const partition = taskId ? 'task-' + run : retained?.partition ?? webPartition
    this.runs.set(run, { group, partition })
  }

  keepAgentTab(run: string, id: string) {
    const task = this.runs.get(run)
    if (!task || task.handoff) return
    const members = this.entries.filter(e => e.tab.groupId === task.group.id && e.lockedBy === run)
    task.handoff = members.find(e => e.tab.id === id)?.tab.id ?? members.at(-1)?.tab.id
  }

  async finishAgentRun(run: string, original?: string) {
    const task = this.runs.get(run)
    this.runs.delete(run)
    if (!task || this.disposed) return
    const { group, handoff } = task
    const members = this.entries.filter(e => e.tab.groupId === group.id)
    const touched = members.some(e => e.lockedBy === run)
    // 未继续操作上次交接的页面时，不因无关的追问而关闭它。
    const pending = members.find(e => e.tab.id === group.handoffTabId && e.lockedBy !== run)
    for (const entry of this.entries) {
      if (entry.lockedBy !== run) continue
      delete entry.lockedBy
      delete entry.fixedViewport
      delete entry.activity
      delete entry.agent
      entry.translator?.initialize()
      const wc = entry.view?.webContents
      if (wc && !wc.isDestroyed()) wc.setBackgroundThrottling(true)
    }
    if (touched) {
      group.handoffTabId = handoff ?? pending?.tab.id
      if (!group.handoffTabId && !members.some(e => e.lockedBy)) {
        if (members.some(e => this.isDownloading(e))) this.deferredClose.add(group.id)
        else {
          this.closeWhere(e => e.tab.groupId === group.id, false, original)
          return
        }
      }
    }
    if (this.active.tab.scheduled && !this.active.lockedBy) this.activate(this.active)
    else this.publish()
  }

  private reusableTabs(run: string) {
    const task = this.runs.get(run)
    if (!task) return []
    return this.entries.filter(e => e.partition === task.partition &&
      !e.tab.error && (!e.lockedBy || e.lockedBy === run) &&
      (!e.tab.groupId || e.tab.groupId === task.group.id || !this.groups.get(e.tab.groupId)?.ai))
  }

  openAgentTab(url: string, run: string, mode: 'open' | 'goto' = 'open') {
    const task = this.runs.get(run)
    const target = httpUrl(url) ?? parsePlayer(url)
    if (!task || !target) throw new Error('无效的任务或网页地址')
    const origin = site(target)
    const candidates = this.reusableTabs(run)
      .sort((a, b) => Number(b.lockedBy === run) - Number(a.lockedBy === run) || b.lastUsed - a.lastUsed)
    const existing = candidates.find(e => e.tab.url === target) ??
      (origin && candidates.find(e => !isSource(e.tab.url) && site(e.tab.url) === origin))
    if (existing) {
      // 只借用操作锁，不改变原分组、所有权或用户焦点。打开站点首页时保留现有页面状态。
      this.lockAgentTab(run, existing.tab.id)
      if (existing.tab.id === task.group.handoffTabId) this.keepAgentTab(run, existing.tab.id)
      if (existing.tab.url !== target && (mode === 'goto' || target !== origin + '/')) this.load(existing, target)
      return existing.tab.id
    }
    const tab = newTab(target)
    this.insert(tab, this.entries.length, true, run)
    return tab.id
  }

  agentPlayer(run: string) {
    const task = this.runs.get(run)
    if (!task) return
    const players = this.reusableTabs(run).filter(e => parsePlayer(e.tab.url))
    const previous = players.find(e => e.tab.id === task.group.handoffTabId)
    if (previous) return previous.tab.id
    if (players.length === 1) return players[0].tab.id
  }

  agentTabs(run: string) {
    const partition = this.runs.get(run)?.partition
    return this.entries.filter(e => e.partition === partition)
      .map(e => ({ id: e.tab.id, title: e.tab.title, url: e.tab.url }))
  }

  agentOpenPage(page: ManagementPage, run: string) {
    return this.showPage(page, run)
  }

  agentDownloads(run: string) {
    const task = this.runs.get(run)
    return task ? this.downloads.state(this.sessionFor(task.partition)) : []
  }

  agentSession(id: string) {
    const entry = this.entries.find(e => e.tab.id === id)
    if (!entry) throw new Error('任务标签已关闭')
    return this.sessionFor(entry.partition)
  }

  private showPage(page: ManagementPage, run?: string) {
    const existing = this.entries.find(e => e.tab.page === page && !e.lockedBy)
    if (existing) {
      if (run) this.lockAgentTab(run, existing.tab.id)
      else this.activate(existing)
      return existing.tab.id
    }
    const tab = { ...newTab(), page, title: pageTitles[page] }
    this.insert(tab, this.entries.length, !!run, run)
    return tab.id
  }

  agentCloseTab(id: string, run: string) {
    const index = this.entries.findIndex(item => item.tab.id === id)
    if (index < 0) throw new Error('标签已关闭')
    if (this.runs.get(run)?.handoff === id || this.entries[index].lockedBy !== run || this.entries[index].agent !== run) {
      throw new Error('只能关闭本次任务创建且无需接手的临时标签')
    }
    this.closeWhere(e => e.tab.id === id, false)
  }

  agentNavigate(id: string, action: 'url' | 'back' | 'forward' | 'reload', url?: string) {
    const entry = this.entries.find(item => item.tab.id === id)
    if (!entry) throw new Error('标签已关闭，请在目标页面重新发起任务')
    const wc = entry.view?.webContents
    if (action === 'url') {
      const target = httpUrl(url)
      if (!target) throw new Error('仅支持不含账号密码的 HTTP 或 HTTPS 地址')
      this.load(entry, target)
      return
    }
    if (action === 'back') {
      if (!wc?.navigationHistory.canGoBack()) throw new Error('没有可后退的历史记录')
      wc.navigationHistory.goBack()
      return
    }
    if (action === 'forward') {
      if (!wc?.navigationHistory.canGoForward()) throw new Error('没有可前进的历史记录')
      wc.navigationHistory.goForward()
      return
    }
    if (!entry.tab.url) throw new Error('当前没有可重新加载的网页')
    if (entry.tab.error || !wc) this.load(entry, entry.tab.url)
    else wc.reload()
  }

  /** 用户明确要求保存时，将截图原图写入数据目录。 */
  async saveAgentScreenshot(buffer: Buffer, label: string, format: 'png' | 'jpeg' | 'webp' = 'png') {
    const dir = join(this.directory, 'screenshots')
    await mkdir(dir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const name = label === '整页截图' ? 'full' : label === '元素截图' ? 'element' : 'viewport'
    const path = join(dir, `${name}-${stamp}-${randomUUID().slice(0, 8)}.${format === 'jpeg' ? 'jpg' : format}`)
    await writeFile(path, buffer)
    return path
  }

  /** Trace JSON and heap snapshots are too large to return to the model. */
  async saveAgentArtifact(kind: 'trace' | 'heap', content: string, suffix = '.json') {
    const dir = join(this.directory, kind === 'trace' ? 'traces' : 'heaps')
    await mkdir(dir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const path = join(dir, `${kind}-${stamp}${suffix}`)
    await writeFile(path, content)
    return path
  }

  /** Screencast frames land as numbered PNGs so the agent can inspect or compose them. */
  async saveAgentFrames(frames: { data: string; time: number }[]) {
    if (!frames.length) return ''
    const dir = join(this.directory, 'screencasts', new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19))
    await mkdir(dir, { recursive: true })
    for (let index = 0; index < frames.length; index++) {
      const name = `${String(index).padStart(4, '0')}.png`
      await writeFile(join(dir, name), Buffer.from(frames[index].data, 'base64'))
    }
    await writeFile(join(dir, 'frames.json'), JSON.stringify(
      frames.map((frame, index) => ({ file: `${String(index).padStart(4, '0')}.png`, time: frame.time })), null, 2))
    return dir
  }

  async read(id: string, expectedDoc: string): Promise<Page> {
    const entry = this.entries.find(e => e.tab.id === id)
    const wc = entry?.view?.webContents
    if (!entry) throw new Error('提问时的标签已关闭，请打开网页后重新提问')
    if (!wc || !canAssist(entry.tab.url)) throw new Error('请先打开要读取的网页')
    entry.lastUsed = this.serial++
    const check = () => {
      // 只校验文档身份：同一文档内的路由变化不影响正文，URL 变了也不该判死
      if (this.disposed || entry.view?.webContents !== wc || wc.isDestroyed() ||
          entry.tab.error || entry.tab.loading || wc.isLoadingMainFrame() ||
          entry.doc !== expectedDoc || wc.getURL() !== entry.tab.url) {
        throw new Error('页面正在加载或已变化，请在目标网页加载完成后重新提问')
      }
    }
    check()
    const page = await readPage(wc)
    check()
    return page
  }

  /** 把标签的静音状态对齐到站点静音表；切到别的站点会恢复有声。 */
  private applyMute(entry: Entry): void {
    const key = site(entry.tab.url)
    const muted = !!key && this.muted.has(key)
    entry.tab.muted = muted
    if (entry.view && !entry.view.webContents.isDestroyed()) entry.view.webContents.setAudioMuted(!!entry.tab.scheduled || muted)
  }

  private setMute(id: string, muted: boolean): void {
    const target = this.entries.find(e => e.tab.id === id)
    if (!target) throw new Error('标签已关闭')
    const key = site(target.tab.url)
    if (!key) throw new Error('请先打开网页')
    if (muted) this.muted.add(key)
    else this.muted.delete(key)
    for (const entry of this.entries) {
      if (site(entry.tab.url) === key) this.applyMute(entry)
    }
    this.publish()
  }

  private isDownloading(entry: Entry) {
    const wc = entry.view?.webContents
    return !!wc && !wc.isDestroyed() && this.downloads.downloading(wc.id)
  }

  private closeWhere(match: (entry: Entry, index: number) => boolean, remember = true, original?: string): void {
    const doomed = this.entries.filter((e, i) => !e.lockedBy && match(e, i))
    if (!doomed.length) return
    const activeIndex = this.entries.indexOf(this.active)
    for (const entry of doomed.reverse()) this.remove(this.entries.indexOf(entry), remember)
    if (!this.entries.includes(this.active)) this.selectNeighbor(activeIndex, original)
    else this.publish()
  }

  private selectNeighbor(index: number, original?: string) {
    const next = this.entries.find(e => e.tab.id === original) ?? this.entries[index] ?? this.entries.at(-1)
    if (next) this.activate(next)
    else this.open('')
  }

  // 普通新标签、复制、恢复和拖动都不能打断一个连续的标签页组。
  private boundary(index: number, right = true) {
    const group = this.entries[index]?.tab.groupId
    if (!group || this.entries[index - 1]?.tab.groupId !== group) return index
    return right ? this.entries.findLastIndex(e => e.tab.groupId === group) + 1
      : this.entries.findIndex(e => e.tab.groupId === group)
  }

  private groupTab(entry: Entry, id?: string) {
    if (entry.tab.groupId === id) return
    let group = id ? this.groups.get(id) : undefined
    if (id && (!group || group.ai)) throw new Error('请选择手动创建的标签页组')
    if (id === '') {
      group = { id: randomUUID(), title: entry.tab.title.slice(0, 32) }
      this.groups.set(group.id, group)
    }
    const index = this.entries.indexOf(entry)
    this.entries.splice(index, 1)
    entry.tab.groupId = group?.id
    const last = id ? this.entries.findLastIndex(e => e.tab.groupId === id) : -1
    this.entries.splice(last < 0 ? this.boundary(index) : last + 1, 0, entry)
    this.publish()
  }

  private sessionFor(id: string): Session {
    const existing = this.sessions.get(id)
    if (existing) return existing.ses
    const ses = partition(id)
    if (id === webPartition) {
      this.privacy.bind(ses, wc => !this.disposed && !this.cleaning && this.entries.some(e =>
        e.view?.webContents === wc && !e.lockedBy && !e.agent && !e.tab.error && e.partition === webPartition))
    }
    const detach = this.downloads.attach(ses, () => !this.disposed && !this.cleaning)
    this.sessions.set(id, { ses, detach })
    return ses
  }

  private releaseIdleSessions() {
    for (const [name, { ses, detach }] of this.sessions) {
      if (name === webPartition || this.entries.some(e => e.partition === name) || this.downloads.busy(ses)) continue
      if ([...this.runs.values()].some(r => r.partition === name)) continue
      this.sessions.delete(name)
      detach()
      void ses.closeAllConnections().then(() => ses.clearData()).catch(() => console.warn('未能清理定时任务网站数据'))
    }
  }

  logins(change?: LoginChange) {
    if (this.disposed || this.cleaning) throw new Error('浏览器正在关闭或清除网站数据')
    return this.accounts.settings(change)
  }

  private async clearSiteData(origin?: string) {
    const ses = this.sessionFor(webPartition)
    for (const entry of this.entries) {
      if (entry.partition !== webPartition) continue
      const url = entry.tab.url
      if (origin ? site(url) !== origin : !site(url) && !isTemporaryPage(url)) continue
      this.destroy(entry)
      if (isTemporaryPage(entry.tab.url)) Object.assign(entry.tab, { url: '', title: '新标签页', favicon: undefined })
      Object.assign(entry.tab, { back: false, forward: false, loading: false, error: undefined })
    }
    this.publish()
    if (!origin) {
      await ses.closeAllConnections()
      await ses.clearAuthCache()
    }
    await ses.clearStorageData({ ...(origin && { origin }), storages: ['cachestorage'] })
    await ses.clearData({
      dataTypes: ['cookies', 'fileSystems', 'indexedDB', 'localStorage', 'serviceWorkers', 'webSQL', 'backgroundFetch'],
      ...(origin && { origins: [origin], originMatchingMode: 'origin-in-all-contexts' })
    })
  }

  dispose(reset = false): Promise<void> {
    return this.shutdown ??= this.finish(reset)
  }

  private async finish(reset: boolean) {
    this.disposed = true
    clearTimeout(this.timer)
    this.downloads.dispose()
    await this.extensions?.dispose(reset)
    for (const entry of this.entries) this.destroy(entry)
    await this.cleaning?.catch(() => {})
    this.save()
    const results = await Promise.allSettled([...this.sessions].map(async ([id, { ses, detach }]) => {
      detach()
      if (id !== webPartition) {
        await ses.clearData()
        return
      }
      ses.flushStorageData()
      await ses.cookies.flushStore()
    }))
    this.sessions.clear()
    const clean = results.every(r => r.status === 'fulfilled')
    if (!clean) console.warn('未能完成网站数据清理')
    this.save(clean)
  }

  private send(channel: 'state' | 'visit' | 'found', value: BrowserState | Site | { index: number; count: number }): void {
    if (!this.disposed && !this.win.isDestroyed() && !this.win.webContents.isDestroyed()) {
      this.win.webContents.send(channel, value)
    }
  }

  private publish(): void {
    if (this.disposed) return
    for (const [id, group] of this.groups) {
      const members = this.entries.filter(e => e.tab.groupId === id)
      if (group.handoffTabId && !members.some(e => e.tab.id === group.handoffTabId)) delete group.handoffTabId
      if (members.length) continue
      this.groups.delete(id)
      this.deferredClose.delete(id)
    }
    this.releaseIdleSessions()
    this.layout()
    this.extensions?.tabsChanged()
    this.send('state', this.state())
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = undefined
        this.save()
      }, 200)
    }
  }

  private layout(): void {
    if (this.win.isDestroyed()) return
    // Never show a previous document under the address of a pending load.
    const { view, tab, pending, httpAuth } = this.active
    const next = this.area && !pending && !httpAuth?.prompt && !tab.error && tab.url ? view : undefined
    if (this.attached && this.attached !== next) this.detach(this.attached)
    if (!next || !this.area) return
    if (this.active.lockedBy) {
      this.picker?.abort()
      // 离屏渲染仍跟随网页区域，避免侧栏开合或调整窗口后预览出现留白。
      const { width, height } = this.active.fixedViewport ? next.getBounds() : this.area
      next.setBounds({ x: -width - 1, y: 0, width, height })
      if (next.webContents.isFocused()) this.win.webContents.focus()
    } else next.setBounds(this.area)
    if (this.attached !== next) {
      this.win.contentView.addChildView(next, 0) // 网页始终位于浮动助手下方
      next.setVisible(true)
      this.attached = next
    }
  }

  private detach(view: WebContentsView): void {
    this.picker?.abort()
    this.attached = undefined
    if (!this.win.isDestroyed()) {
      const wc = view.webContents
      const focused = wc && !wc.isDestroyed() && wc.isFocused()
      if (wc && !wc.isDestroyed()) view.setVisible(false)
      this.win.contentView.removeChildView(view)
      if (focused && !this.win.webContents.isDestroyed()) this.win.webContents.focus()
    }
  }

  private destroy(entry: Entry): void {
    entry.httpAuth?.cancel()
    entry.httpAuth = undefined
    const view = entry.view
    if (!view) return
    entry.disposePlayer?.()
    entry.disposePlayer = undefined
    entry.translator?.reset()
    entry.translator = undefined
    entry.view = undefined
    entry.pending = false
    entry.find = undefined
    if (this.attached === view) this.detach(view)
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false })
  }

  private activate(entry: Entry): void {
    if (this.active !== entry && this.active.find !== undefined) {
      this.active.view?.webContents.stopFindInPage('clearSelection')
      this.active.find = undefined
      this.send('found', { index: 0, count: 0 })
    }
    // 保留的后台页面在用户真正打开前仍保持静音，也不接收主窗口快捷键。
    if (entry.tab.scheduled && !entry.lockedBy) {
      delete entry.tab.scheduled
      if (entry.view) this.bindShortcuts(entry.view.webContents)
      this.applyMute(entry)
    }
    this.active = entry
    entry.lastUsed = this.serial++
    if (!entry.view && entry.tab.url && !entry.tab.error && !this.cleaning) this.load(entry, entry.tab.url)
    else this.publish()
  }

  private open(raw: string, background = false, after?: string, partition = webPartition): void {
    const url = raw === '' ? '' : pageUrl(raw)
    if (url === undefined) throw new Error('不支持的网页、本地文件或播放器地址')
    const existing = url && this.entries.find(e => e.tab.url === url && e.partition === partition && !e.lockedBy)
    if (existing) {
      if (!background) this.activate(existing)
      return
    }
    // 「在右侧新增标签页」把新标签插到指定标签之后；否则追加到末尾。
    const at = after ? this.entries.findIndex(e => e.tab.id === after) : -1
    this.insert(newTab(url), at >= 0 ? at + 1 : this.entries.length, background, undefined, partition)
  }

  private evictionCandidate(): Entry | undefined {
    const tabs = this.entries
    if (tabs.length < this.limit) return
    const candidates = tabs.filter(e => !e.lockedBy && !this.isDownloading(e))
    if (!candidates.length) throw new Error(`标签已达上限（${this.limit}）且都在使用，请等待任务结束或手动关闭标签`)
    return candidates.reduce((a, b) => a.lastUsed < b.lastUsed ? a : b)
  }

  private entry(tab: Tab, partition = webPartition): Entry {
    return { tab, lastUsed: this.serial++, doc: randomUUID(), partition }
  }

  private insert(tab: Tab, index: number, background = false, run?: string, partition = webPartition, popup?: Popup): void {
    if (run) {
      const task = this.runs.get(run)
      if (!task || this.disposed || this.cleaning) throw new Error('任务已结束')
      if (this.entries.length >= this.limit) throw new Error('标签已达上限，请先关闭部分标签')
      partition = task.partition
      if (partition !== webPartition) tab.scheduled = true
      tab.groupId = task.group.id
      this.groups.set(task.group.id, task.group)
      this.deferredClose.delete(task.group.id)
      const last = this.entries.findLastIndex(e => e.tab.groupId === tab.groupId)
      if (last >= 0) index = last + 1
    } else {
      const oldest = this.evictionCandidate()
      if (oldest) {
        const at = this.entries.indexOf(oldest)
        this.remove(at)
        if (at < index) index--
      }
      index = this.boundary(index)
    }
    const entry = this.entry(tab, partition)
    entry.agent = run
    entry.lockedBy = run
    // window.open 已由 Chromium 创建并开始导航。再次 loadURL 会丢失 opener、POST 和初始文档。
    if (popup) {
      entry.view = this.createView(entry, undefined, popup)
      if (!tab.url.startsWith('about:blank')) entry.pending = tab.loading = true
    }
    this.entries.splice(index, 0, entry)
    if (!background) this.activate(entry)
    else if (tab.url && !popup) this.load(entry, tab.url)
    else this.publish()
  }

  private remove(index: number, remember = true): Entry {
    const [entry] = this.entries.splice(index, 1)
    const { url, title, favicon, page } = entry.tab
    if (remember && this.privacy.settings.rememberHistory && entry.partition === webPartition && !isTemporaryPage(url)) {
      this.closed.push({ index, tab: { ...newTab(url), title, favicon, page } })
      if (this.closed.length > 25) this.closed.shift()
    }
    this.destroy(entry)
    return entry
  }

  private close(index: number, openerId?: string): void {
    const entry = this.remove(index)
    if (this.active === entry) this.selectNeighbor(index, openerId)
    else this.publish()
  }

  private load(entry: Entry, url: string): void {
    entry.httpAuth?.cancel()
    const { tab } = entry
    const player = parsePlayer(url)
    if (entry.view?.webContents.isCrashed() || entry.disposePlayer || player) this.destroy(entry)
    if (!entry.view) entry.view = this.createView(entry, player)
    const wc = entry.view.webContents
    delete tab.page
    if (tab.url !== url) {
      tab.title = urlTitle(url)
      tab.favicon = undefined
    }
    tab.url = url
    tab.error = undefined
    tab.loading = true
    entry.pending = true
    // 换站点后按站点静音表恢复/解除静音。
    this.applyMute(entry)
    entry.translator?.reset()
    // 主动 load 一定是新文档（即使 URL 相同，例如刷新）
    entry.doc = randomUUID()
    this.publish()
    void wc.loadURL(url).catch(error => {
      // did-fail-load normally provides a better error. Superseded loads and
      // downloads reject with ERR_ABORTED and must not replace the new page.
      if (entry.view?.webContents === wc && entry.pending && tab.url === url && !tab.error &&
          error.code !== 'ERR_ABORTED' && error.errno !== -3) {
        this.fail(entry, '无法打开此网页，请检查网络后重试')
      }
    })
  }

  private fail(entry: Entry, message: string): void {
    entry.httpAuth?.cancel()
    entry.pending = false
    entry.tab.error = message
    entry.tab.loading = false
    this.publish()
  }

  private createView(entry: Entry, player?: string, popup?: Popup): WebContentsView {
    const { tab } = entry
    const ses = player ? partition('player-' + tab.id) : this.sessionFor(entry.partition)
    if (player) entry.disposePlayer = bindPlayer(ses, player)
    const accounts = entry.partition === webPartition && !tab.scheduled
    const webPreferences: Electron.WebPreferences = {
      preload: accounts ? join(__dirname, '../preload/accounts.cjs') : undefined,
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      webviewTag: false, webSecurity: true, allowRunningInsecureContent: false,
      autoplayPolicy: player ? 'no-user-gesture-required' : undefined,
      navigateOnDragDrop: false
    }
    const view = new WebContentsView({
      ...(popup && { webContents: popup.contents }),
      webPreferences: { ...webPreferences, session: ses }
    })
    view.setVisible(false)
    if (entry.lockedBy) this.prepareTaskView(view)
    const wc = view.webContents
    if (entry.tab.muted || entry.tab.scheduled) wc.setAudioMuted(true)
    const live = () => !this.disposed && entry.view === view && !wc.isDestroyed()
    if (accounts && !player) {
      entry.httpAuth = bindHttpAuth(wc, () => live() && !this.cleaning && !entry.lockedBy && !entry.agent,
        () => this.publish(), this.accounts)
      const available = () => live() && !entry.lockedBy && !entry.agent && !entry.pending &&
        !tab.error && !this.cleaning && !!httpUrl(tab.url) && wc.getURL() === tab.url
      entry.translator = new PageTranslator(wc, this.translations, available, () => this.send('state', this.state()))
    }
    if (accounts && !player && this.extensions) {
      const extensions = this.extensions
      wc.on('dom-ready', () => { if (live()) this.syncStore(entry) })
      wc.on('did-navigate-in-page', (_event, _url, main) => { if (main && live()) this.syncStore(entry) })
      wc.ipc.handle('store:activate', async (event, requested: unknown) => {
        if (!live() || this.cleaning || this.visible !== view || entry !== this.active || entry.pending || tab.error ||
          event.senderFrame !== wc.mainFrame || wc.getURL() !== tab.url || event.senderFrame.url !== tab.url) {
          throw new Error('请在当前扩展详情页操作')
        }
        const id = storeDetailId(tab.url)
        if (!id || requested !== id) throw new Error('扩展详情页已切换，请重试')
        if (extensions.storeState(id).installed) this.showPage('extensions')
        else await extensions.change({ type: 'store', value: id })
      })
    }
    if (accounts) wc.ipc.on('files:dropped', (event, paths: unknown) => {
      if (!live() || entry !== this.active || this.visible !== view || this.cleaning ||
          event.senderFrame !== wc.mainFrame || !Array.isArray(paths)) return
      for (const path of paths) {
        const address = typeof path === 'string' && droppedAddress(path)
        if (!address) continue
        if (player && paths.length === 1 && parsePlayer(address)) {
          this.load(entry, address)
          return
        }
        try { this.open(address) } catch { break }
      }
    })
    if (accounts && !player) this.accounts.bind(view, () =>
      live() && entry === this.active && this.visible === view && !entry.pending && !tab.error &&
      !this.cleaning ? entry.doc : undefined)
    entry.consoleCounts = { warnings: 0, errors: 0 }
    wc.on('console-message', details => {
      if (!live() || !entry.consoleCounts || details.frame !== wc.mainFrame) return
      if (details.level === 'warning') entry.consoleCounts.warnings++
      if (details.level === 'error') entry.consoleCounts.errors++
    })
    if (!entry.tab.scheduled) this.bindShortcuts(wc)
    const touch = () => {
      if (!live() || entry !== this.active || entry.tab.scheduled) return
      entry.lastUsed = this.serial++
    }
    wc.on('focus', () => {
      if (live() && entry.lockedBy && !this.win.isDestroyed()) this.win.webContents.focus()
    })
    wc.on('before-input-event', touch)
    wc.on('before-mouse-event', (_, input) => { if (input.type === 'mouseDown') touch() })
    // 站点不可导航到本地文件或播放器。播放器换源时重新绑定隔离的协议处理器。
    const filter = (event: { url: string; isMainFrame?: boolean; preventDefault(): void }) => {
      if (player) {
        event.preventDefault()
        return
      }
      if (event.isMainFrame === false && event.url === 'about:srcdoc') return
      if (!webPageUrl(event.url) && !(localFile(wc.getURL()) && localFile(event.url))) event.preventDefault()
    }
    wc.on('will-navigate', event => {
      filter(event)
      if (!player || !live() || entry.lockedBy) return
      const address = parsePlayer(event.url)
      if (!address) return void dialog.showMessageBox(this.win, { message: '请输入有效的网络媒体地址或选择本地音视频文件' })
      setImmediate(() => { if (live() && !entry.lockedBy) this.load(entry, address) })
    })
    wc.on('will-frame-navigate', event => {
      if (!player || !event.isMainFrame) filter(event)
    })
    wc.on('will-redirect', filter)
    wc.setWindowOpenHandler(({ url, disposition }) => {
      const target = webPageUrl(url || 'about:blank')
      const run = entry.lockedBy
      const allowed = () => live() && !this.cleaning && run === entry.lockedBy &&
        (!run || this.runs.get(run)?.partition === entry.partition)
      if (!target || player || !allowed()) return { action: 'deny' }
      if (downloadInvoice(wc, target) || this.entries.length >= this.limit) return { action: 'deny' }
      return {
        action: 'allow',
        outlivesOpener: true,
        overrideBrowserWindowOptions: { webPreferences },
        createWindow: (options: Electron.WebContentsViewConstructorOptions) => {
          // Electron 要求返回原生创建的同一个 WebContents。容量变化时不得淘汰其他标签。
          const child = options.webContents!
          if (!allowed() || this.entries.length >= this.limit || child.session !== ses) {
            child.setWindowOpenHandler(() => ({ action: 'deny' }))
            setImmediate(() => { if (!child.isDestroyed()) child.close({ waitForBeforeUnload: false }) })
            return child
          }
          const background = !!run || disposition === 'background-tab'
          this.insert(newTab(target), this.entries.length, background, run, entry.partition, {
            contents: child, openerId: tab.id
          })
          return child
        }
      }
    })
    const currentUrl = () => liveUrl(wc.getURL() || (tab.url.startsWith('about:blank') ? tab.url : ''))
    const pageTitle = (title: string) => isSource(tab.url) || tab.url === 'data:'
      ? urlTitle(tab.url) : title.trim().slice(0, 512) || urlTitle(tab.url)
    const history = () => {
      tab.back = wc.navigationHistory.canGoBack()
      tab.forward = wc.navigationHistory.canGoForward()
    }
    const visit = () => {
      if (this.privacy.settings.rememberHistory && entry.partition === webPartition && !tab.error && tab.url && !isSource(tab.url) && !isTemporaryPage(tab.url) && tab.url === wc.getURL()) {
        this.send('visit', {
          title: tab.title, url: tab.url, time: Date.now(), favicon: tab.favicon
        })
      }
    }
    const commit = (raw: string, sameDocument: boolean) => {
      if (!live()) return
      if (entry === this.active) this.picker?.abort()
      // 源代码页的 did-navigate 回报的是内层 http 地址，真实地址以 getURL 为准
      const url = currentUrl() ?? webPageUrl(raw)
      // 同文档路由切换不换文档代号：ref 仍然有效，任务不该被判死
      if (!sameDocument) {
        entry.doc = randomUUID()
        entry.translator?.reset()
      }
      if (entry.activity) delete entry.activity.target
      entry.pending = false
      if (!url) {
        this.fail(entry, '不支持的地址')
        return
      }
      tab.url = url
      tab.error = undefined
      if (sameDocument) {
        tab.loading = wc.isLoadingMainFrame()
      } else {
        tab.favicon = undefined
        tab.title = urlTitle(url)
        this.applyMute(entry)
      }
      history()
      this.publish()
      if (sameDocument) visit()
    }
    wc.on('did-start-navigation', event => {
      if (!live() || !event.isMainFrame) return
      if (entry === this.active) this.picker?.abort()
      if (event.isSameDocument || !liveUrl(event.url)) return
      // 跨文档导航一开始就换代号：新文档还没 commit 的这段时间里，旧 ref 必须失效
      entry.doc = randomUUID()
      entry.translator?.reset()
      if (entry.activity) delete entry.activity.target
      entry.consoleCounts = { warnings: 0, errors: 0 }
      tab.loading = true
      if (tab.error) entry.pending = true
      tab.error = undefined
      this.publish()
    })
    wc.on('did-navigate', (_event, url) => commit(url, false))
    wc.on('did-navigate-in-page', (_event, url, main) => {
      if (main) commit(url, true)
    })
    wc.on('did-finish-load', () => {
      if (!live() || tab.error || currentUrl() !== tab.url) return
      tab.title = pageTitle(wc.getTitle())
      visit()
    })
    wc.on('did-stop-loading', () => {
      if (!live()) return
      entry.pending = false
      tab.loading = false
      if (tab.url && !tab.error) {
        const actual = currentUrl()
        if (actual) {
          if (tab.url !== actual) {
            tab.url = actual
            this.applyMute(entry)
          }
          tab.title = pageTitle(wc.getTitle())
        } else if (!wc.getURL() && httpUrl(tab.url)) {
          // 首次导航转为下载或被取消时没有文档提交。保留下载所属的视图，
          // 但恢复新标签页，避免下次启动时再次访问下载链接。
          Object.assign(tab, { url: '', title: '新标签页', favicon: undefined })
          this.applyMute(entry)
        } else tab.error = '网页未加载，请重试'
      }
      // 下载或取消跳转时原文档可能保留，不会再次触发 dom-ready。
      if (!entry.translator?.state) entry.translator?.initialize()
      history()
      this.publish()
    })
    wc.on('did-fail-load', (_event, code, description, raw, main) => {
      if (!live() || !main || code === -3) return
      const url = liveUrl(raw)
      // 源代码页失败时事件回报的是内层地址，别把 view-source: 前缀丢掉。
      if (url && !(isSource(tab.url) && tab.url === `view-source:${url}`)) tab.url = url
      history()
      this.fail(entry, `网页加载失败（${description || code}）`)
    })
    wc.on('page-title-updated', (_event, title) => {
      if (!live() || tab.error || currentUrl() !== tab.url || isSource(tab.url)) return
      tab.title = pageTitle(title)
      this.publish()
    })
    wc.on('page-favicon-updated', (_event, urls) => {
      // The shell's <img> uses a persistent session, never request private favicons there.
      if (!live() || entry.partition !== webPartition || tab.error || currentUrl() !== tab.url || isSource(tab.url)) return
      tab.favicon = urls.map(httpUrl).find(Boolean)
      this.publish()
      // 图标常在 did-finish-load 之后才到，补发一次访问记录把 favicon 写进历史。
      if (tab.favicon) visit()
    })
    wc.on('found-in-page', (_event, result) => {
      if (live() && entry === this.active && result.requestId === entry.find) {
        this.send('found', { index: result.activeMatchOrdinal, count: result.matches })
      }
    })
    wc.on('render-process-gone', () => {
      if (live()) this.fail(entry, '网页进程已退出，请重新加载')
    })
    wc.on('destroyed', () => {
      if (entry.view !== view || this.disposed) return
      entry.disposePlayer?.()
      entry.disposePlayer = undefined
      entry.view = undefined
      if (this.attached === view) this.detach(view)
      if (popup) {
        // window.close() 会销毁子页面。主动关标签时 destroy 已先解除 entry.view。
        const index = this.entries.indexOf(entry)
        if (index >= 0) this.close(index, popup.openerId)
        return
      }
      this.fail(entry, '网页已关闭，请重新加载')
    })
    const openLink = (url: string | undefined) => {
      if (!url || !live()) return
      void this.act({ type: 'open', url }).catch(error =>
        dialog.showMessageBox(this.win, { message: error.message }))
    }
    // 开发者工具的「Open in new tab」由被检查的页面接收，不经过 window.open。
    wc.on('devtools-open-url', (_event, url) => openLink(httpUrl(url)))
    wc.on('context-menu', (_event, params) => {
      if (!live() || this.visible !== view) return
      const items: MenuItemConstructorOptions[] = []
      const link = httpUrl(params.linkURL)
      if (link) items.push({ label: '在新标签页中打开链接', click: () => openLink(link) })
      if (params.isEditable) items.push({ label: '剪切', role: 'cut', enabled: params.editFlags.canCut })
      if (params.editFlags.canCopy) items.push({ label: '复制', role: 'copy' })
      if (entry.translator?.state && params.selectionText.trim() && !params.isEditable && params.frame === wc.mainFrame) {
        const doc = entry.doc
        items.push({ label: '翻译选中文本', click: () => {
          if (live() && this.visible === view && entry.doc === doc) {
            entry.translator?.selection(params.selectionText, params.x, params.y)
          }
        } })
      }
      if (params.isEditable) items.push({ label: '粘贴', role: 'paste', enabled: params.editFlags.canPaste })
      if (accounts && !player && params.isEditable && params.formControlType === 'input-password' &&
          params.frame === wc.mainFrame && /^https?:\/\//.test(wc.mainFrame.origin)) {
        const doc = entry.doc
        const origin = wc.mainFrame.origin
        items.push({ label: '记住密码…', click: () => {
          if (live() && this.visible === view && !this.cleaning && !entry.pending && !tab.error &&
              entry.doc === doc && wc.mainFrame.origin === origin) wc.mainFrame.send('account:remember', origin)
        } })
      }
      if (items.length) items.push({ type: 'separator' })
      const page = tab.url && !tab.error && !isSource(tab.url)
      items.push(
        { label: '后退', enabled: tab.back, click: () => this.act({ type: 'back' }) },
        { label: '前进', enabled: tab.forward, click: () => this.act({ type: 'forward' }) },
        { label: '重新加载', click: () => this.act({ type: 'reload' }) }
      )
      // 源代码页没有可检查的 DOM，检查与查看源代码对它也不适用。
      if (page && !parsePlayer(tab.url)) {
        const run = (task: () => void) => () => {
          try { task() } catch (error) {
            void dialog.showMessageBox(this.win, { message: (error as Error).message })
          }
        }
        items.push(
          { type: 'separator' },
          { label: '打印…', click: run(() => this.printPage()) },
          { label: '查看网页源代码', enabled: !isTemporaryPage(tab.url), click: run(() => this.viewSource()) },
          { label: '检查', accelerator: 'F12', click: run(() => this.inspect(params)) }
        )
      }
      if (accounts && !player && this.extensions) {
        const menus = this.extensions.menus(params)
        if (menus.length) items.push({ type: 'separator' }, ...menus)
      }
      Menu.buildFromTemplate(items).popup({ window: this.win })
    })
    return view
  }
}
