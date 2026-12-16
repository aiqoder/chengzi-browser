import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dialog, Menu, session, WebContentsView } from 'electron'
import type { BrowserWindow, MenuItemConstructorOptions, Session, WebContents } from 'electron'
import { defaultProfile, isPrivate, pageTitles, profileColors, type ManagementPage } from '../shared/browser-extra'
import type { AgentActivity, AgentTarget, BrowserAction, BrowserState, Page, Rect, Site, Tab, TimelineStep } from '../shared/types'
import { Downloads } from './browser-downloads'
import { LoginAccounts } from './login-accounts'
import { readPage } from './browser-page'
import { partitionName, removePartition, saveProfiles, validColor, type Profile } from './browser-profiles'
import { httpUrl, isSource, newTab, pageUrl, restoreTabs, saveTabs, urlTitle } from './browser-store'

interface Entry {
  tab: Tab
  view?: WebContentsView
  consoleCounts?: { warnings: number; errors: number }
  lastUsed: number
  holds: number
  agent?: string // 本轮新建、结束时可回收
  activity?: AgentActivity
  lockedBy?: string // 当前任务独占，接手保留与操作锁相互独立
  /**
   * 文档代号：跨文档导航（含刷新）才换，同文档路由变化不换。
   * Agent 用它确认「还是我发起任务时的那一份文档」，ref 也只在这份文档里有效。
   */
  doc: string
  pending?: boolean
  find?: number
}

// Sessions outlive individual windows. Install policies once per partition,
// before any WebContents can start loading a remote document.
const configured = new WeakSet<Session>()

function partition(profile: string): Session {
  const ses = session.fromPartition(partitionName(profile))
  if (!configured.has(ses)) {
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
  private readonly file: string
  private profiles: Profile[]
  private readonly pendingDeletes: string[]
  private readonly entries: Entry[]
  private closed: { tab: Tab; index: number }[] = []
  private readonly sessions = new Map<string, { ses: Session; detach: () => void }>()
  private readonly cleaning = new Map<string, Promise<void>>()
  /** 按账号空间记录被静音的站点（origin），与标签的 muted 标记保持同步。 */
  private readonly muted = new Map<string, Set<string>>()
  private readonly downloads: Downloads
  private readonly accounts: LoginAccounts
  private readonly limit: number
  private autoCloseAI: boolean
  private readonly pendingSpaces = new Set<string>()
  private serial = 0
  private active: Entry
  private attached?: WebContentsView
  private get visible() { return this.active.lockedBy ? undefined : this.attached }
  private area: Rect | null = null
  private timer?: NodeJS.Timeout
  private disposed = false
  private shutdown?: Promise<void>

  constructor(
    private readonly win: BrowserWindow,
    private readonly directory: string,
    private readonly bindShortcuts: (wc: WebContents) => void
  ) {
    this.file = join(directory, 'tabs.json')
    this.accounts = new LoginAccounts(win, directory)
    this.downloads = new Downloads(join(directory, 'downloads'), () => this.send('state', this.state()))
    const saved = restoreTabs(this.file)
    const limit = Number(process.env.CHENGZI_MAX_TABS)
    this.limit = Number.isSafeInteger(limit) && limit > 0 ? limit : 16
    this.autoCloseAI = saved.autoCloseAI
    this.profiles = saved.profiles
    this.pendingDeletes = saved.pending
    saveProfiles(this.file, this.profiles, this.pendingDeletes)
    if (saved.unclean) {
      this.win.once('ready-to-show', () => {
        void dialog.showMessageBox(this.win, { message: '上次浏览器未正常退出，如网站登录失效，请重新登录。' })
      })
    }
    this.entries = saved.tabs.map(tab => this.entry(tab))
    for (const entry of this.entries) {
      const key = site(entry.tab.url)
      if (key && entry.tab.muted) {
        const set = this.muted.get(entry.tab.profile) ?? new Set<string>()
        set.add(key)
        this.muted.set(entry.tab.profile, set)
      }
    }
    this.active = this.entries.find(e => e.tab.id === saved.active)!
    for (const profile of this.profiles) {
      const tabs = this.tabsFor(profile.id)
      while (tabs.length > this.limit) {
        const candidate = tabs.find(e => e !== this.active && !e.tab.selected) ?? tabs.find(e => e !== this.active)!
        tabs.splice(tabs.indexOf(candidate), 1)
        this.remove(this.entries.indexOf(candidate))
      }
    }
    this.activate(this.active)
  }

  private tabsFor(profile: string) {
    return this.entries.filter(e => e.tab.profile === profile)
  }

  // 窗口只接收当前空间的标签。写盘时保存全部普通空间。
  private save() {
    saveTabs(this.file, {
      profiles: this.profiles, active: this.active.tab.id, autoCloseAI: this.autoCloseAI,
      tabs: this.entries.map(e => e.tab)
    })
  }

  state(): BrowserState {
    return {
      autoCloseAI: this.autoCloseAI,
      tabs: this.tabsFor(this.active.tab.profile).map(e => ({
        ...e.tab, locked: !!e.lockedBy, activity: e.activity,
        zoom: e === this.active && e.view && !e.view.webContents.isDestroyed()
          ? Math.round(e.view.webContents.getZoomFactor() * 100) : undefined
      })),
      active: this.active.tab.id,
      closed: this.closed.filter(s => s.tab.profile === this.active.tab.profile && s.tab.url)
        .reverse().slice(0, 5).map(s => ({ ...s.tab })),
      profiles: this.profiles.filter(p => !this.pendingSpaces.has(p.id)).map(p => {
        const tabs = this.tabsFor(p.id)
        return { ...p, tabCount: tabs.length, hasPages: tabs.length > 1 || !!(tabs[0]?.tab.url || tabs[0]?.tab.page) }
      }),
      downloads: this.agentDownloads(this.active.tab.profile)
    }
  }

  // 短期保护只阻止容量回收，AI 操作锁还阻止用户输入和标签操作。
  protect(ids: string[]): () => void {
    const held = this.entries.filter(entry => ids.includes(entry.tab.id))
    for (const entry of held) {
      entry.holds++
      entry.lastUsed = this.serial++
    }
    return () => { for (const entry of held.splice(0)) entry.holds-- }
  }

  async act(action: BrowserAction): Promise<void> {
    if (this.disposed) return
    const entry = this.active
    const wc = entry.view?.webContents
    const target = 'id' in action && action.id ? this.entries.find(e => e.tab.id === action.id) : entry
    if (target?.lockedBy && ['navigate', 'back', 'forward', 'reload', 'stop', 'find', 'zoom', 'close', 'mute', 'duplicate'].includes(action.type)) {
      throw new Error('AI 正在操作此标签，任务结束后自动解锁')
    }
    if (['navigate', 'back', 'forward', 'reload', 'stop', 'find', 'zoom'].includes(action.type)) {
      entry.lastUsed = this.serial++
    }
    if ('id' in action && ['switch', 'close', 'reload', 'duplicate', 'mute', 'close-others', 'close-right', 'close-left', 'move'].includes(action.type)
      && action.id && !this.tabsFor(entry.tab.profile).some(e => e.tab.id === action.id)) {
      throw new Error('该标签不在当前账号空间')
    }
    switch (action.type) {
      case 'auto-close-ai':
        if (typeof action.enabled !== 'boolean') throw new Error('无效的自动关闭设置')
        this.autoCloseAI = action.enabled
        this.save()
        this.publish()
        break
      case 'switch-profile':
        this.switchProfile(action.id)
        break
      case 'profile':
      case 'create-profile':
      case 'edit-profile':
        this.updateProfile(action)
        break
      case 'clear-profile':
      case 'delete-profile': {
        if (action.confirmed !== true) throw new Error('请先确认操作')
        this.requireProfile(action.id)
        if (this.tabsFor(action.id).some(e => e.lockedBy)) throw new Error('请先停止此空间的 AI 任务')
        const task = this.cleanProfile(action.id, action.type === 'delete-profile')
        this.cleaning.set(action.id, task)
        try { await task } finally {
          this.cleaning.delete(action.id)
          if (!this.disposed && this.active.tab.profile === action.id) this.activate(this.active)
        }
        break
      }
      case 'clear-history':
        this.closed = action.profile ? this.closed.filter(saved => saved.tab.profile !== action.profile) : []
        this.publish()
        break
      case 'download':
        this.downloads.act(action)
        break
      case 'clear-downloads':
        this.downloads.forget(entry.tab.profile)
        this.publish()
        break
      case 'manage': {
        const { page } = action
        if (typeof page !== 'string' || !Object.hasOwn(pageTitles, page)) throw new Error('未知的内部页面')
        this.showPage(entry.tab.profile, page)
        break
      }
      case 'copy-to-profile': {
        const source = this.tabsFor(entry.tab.profile).find(e => e.tab.id === action.tab)
        if (!source) throw new Error('来源标签已关闭')
        const release = this.protect([action.tab])
        try { this.open(source.tab.url, action.profile) } finally { release() }
        break
      }
      case 'open':
        this.open(action.url ?? '', action.profile ?? entry.tab.profile, false, action.after)
        break
      case 'navigate': {
        const url = pageUrl(action.url)
        if (!url) throw new Error('不支持的地址，仅允许不含账号密码的 HTTP 或 HTTPS 地址')
        this.load(entry, url)
        break
      }
      case 'switch': {
        const target = this.entries.find(e => e.tab.id === action.id)
        if (target && target.tab.profile === entry.tab.profile) {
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
          this.closed.findIndex(s => s.tab.id === action.id && s.tab.profile === entry.tab.profile) : this.closed.findLastIndex(s => s.tab.profile === entry.tab.profile)
        const saved = this.closed[index]
        if (saved) {
          this.requireProfile(saved.tab.profile)
          this.evictionCandidate(saved.tab.profile)
          this.closed.splice(index, 1)
          const anchor = this.tabsFor(saved.tab.profile)[saved.index]
          this.insert(saved.tab, anchor ? this.entries.indexOf(anchor) : this.entries.length)
        }
        break
      }
      case 'move': {
        const tabs = this.tabsFor(entry.tab.profile)
        const from = tabs.find(t => t.tab.id === action.id)
        const to = tabs[action.index]
        if (!from || !to || from === to) return
        const index = this.entries.indexOf(to)
        this.entries.splice(this.entries.indexOf(from), 1)
        this.entries.splice(index, 0, from)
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
        this.insert(newTab(target.tab.profile, target.tab.url), this.entries.indexOf(target) + 1)
        break
      }
      case 'mute':
        this.setMute(action.id, action.muted === true)
        break
      case 'close-others': {
        const target = this.entries.find(e => e.tab.id === action.id)
        if (!target) throw new Error('标签已关闭')
        this.closeWhere(item => item !== target, target.tab.profile)
        if (this.entries.includes(target)) this.activate(target)
        break
      }
      case 'close-right': {
        const index = this.entries.findIndex(e => e.tab.id === action.id)
        if (index < 0) throw new Error('标签已关闭')
        this.closeWhere((_, i) => i > index, this.entries[index].tab.profile)
        break
      }
      case 'close-left': {
        const index = this.entries.findIndex(e => e.tab.id === action.id)
        if (index < 0) throw new Error('标签已关闭')
        this.closeWhere((_, i) => i < index, this.entries[index].tab.profile)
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
    if (isSource(tab.url)) return
    this.open(`view-source:${tab.url}`, tab.profile)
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

  /** 右键「检查」：打开开发者工具并定位到坐标处的元素。 */
  inspect(x: number, y: number): void {
    if (this.disposed) return
    const { tab, view } = this.active
    const wc = view?.webContents
    if (!wc || wc.isDestroyed() || !tab.url || tab.error) throw new Error('请先打开网页')
    // 源代码页没有可检查的 DOM，DevTools 自己会给出提示，这里只保证不报错。
    wc.inspectElement(Math.round(x), Math.round(y))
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
  agentTarget(id: string, profile: string) {
    const entry = this.entries.find(item => item.tab.id === id)
    if (this.disposed || !entry || entry.tab.profile !== profile || this.cleaning.has(profile)) {
      throw new Error('目标标签已关闭或账号空间已切换，请在目标页面重新发起任务')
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
        wc.getURL() === tab.url && !!httpUrl(tab.url)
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
  lockAgentTab(run: string, id: string, profile: string) {
    const entry = this.entries.find(e => e.tab.id === id && e.tab.profile === profile)
    if (!entry || this.disposed || this.cleaning.has(profile)) throw new Error('任务标签不可用')
    if (entry.lockedBy === run) return
    if (entry.lockedBy) throw new Error('标签正在被其他会话使用，请稍后重试')
    entry.lockedBy = run
    if (!entry.view && entry.tab.url && !entry.tab.error) this.load(entry, entry.tab.url)
    else {
      if (entry.view) this.prepareTaskView(entry.view)
      this.publish(entry)
    }
  }

  // 只广播真实工具步骤的展示字段，参数、表单值和执行结果不进入标签状态。
  agentStep(runId: string, id: string, { id: stepId, title, status, started }: TimelineStep, effect?: AgentActivity['effect']) {
    const entry = this.entries.find(e => e.tab.id === id && e.lockedBy === runId)
    if (!entry || this.pendingSpaces.has(entry.tab.profile)) return
    if (status === 'running') {
      for (const other of this.entries) {
        if (other.activity?.runId === runId) delete other.activity
      }
      entry.activity = { runId, id: stepId, title, status, started, effect }
    } else if (entry.activity?.id === stepId) {
      entry.activity.status = status
    } else return
    if (entry.tab.profile === this.active.tab.profile) this.send('state', this.state())
  }

  agentHighlight(runId: string, id: string, doc: string, target: AgentTarget) {
    const entry = this.entries.find(e => e.tab.id === id && e.lockedBy === runId)
    if (!entry?.activity || entry.doc !== doc || entry.activity.status !== 'running') return
    entry.activity.target = target
    if (entry.tab.profile === this.active.tab.profile) this.send('state', this.state())
  }

  agentResize(id: string, width: number, height: number) {
    const entry = this.entries.find(e => e.tab.id === id)
    if (!entry?.view || !entry.lockedBy) throw new Error('任务标签不可用')
    entry.view.setBounds({ x: -width - 1, y: 0, width, height })
    return { requested: { width, height }, content: entry.view.getBounds() }
  }

  // 每次执行都有独立的内存分区。需要用户接手时才把它交给空间选择器。
  createTaskProfile(task: { id: string; title: string }) {
    const id = 'private_' + randomUUID().replaceAll('-', '')
    const name = `AI · ${task.title.slice(0, 26)} · ${id.slice(-6)}`
    this.pendingSpaces.add(id)
    this.profiles.push({ id, name, private: true, taskId: task.id, color: profileColors[2],
      createdAt: Date.now(), lastUsedAt: 0 })
    return id
  }

  // 只回收本轮创建且未被接手的标签。保留已有页、用户接管页和其他会话正在用的页。
  async finishAgentRun(run: string, profile: string, original?: string) {
    if (this.disposed) return
    const temporary = this.pendingSpaces.has(profile)
    const busy = this.downloads.busy(profile)
    const owned = this.entries.filter(e => e.agent === run && e.tab.profile === profile)
    const locked = this.entries.filter(e => e.lockedBy === run && e.tab.profile === profile)
    if (!temporary && !owned.length && !locked.length) return
    for (const entry of locked) {
      delete entry.lockedBy
      delete entry.activity
      const wc = entry.view?.webContents
      if (wc && !wc.isDestroyed()) wc.setBackgroundThrottling(true)
    }
    for (const entry of owned) {
      if (!this.autoCloseAI || entry.holds || busy) {
        delete entry.agent
      } else {
        this.remove(this.entries.indexOf(entry), false)
      }
    }
    if (temporary) {
      const tabs = this.tabsFor(profile)
      if (this.autoCloseAI && !tabs.length && !busy) {
        this.profiles = this.profiles.filter(p => p.id !== profile)
        this.pendingSpaces.delete(profile)
        const session = this.sessions.get(profile)
        this.sessions.delete(profile)
        this.downloads.forget(profile)
        if (session) {
          session.detach()
          await session.ses.closeAllConnections()
          await session.ses.clearData()
        }
        return
      }
      this.pendingSpaces.delete(profile)
    }
    if (!this.entries.includes(this.active)) {
      const previous = this.entries.find(e => e.tab.id === original && e.tab.profile === profile)
      if (previous) this.activate(previous)
      else this.switchProfile(profile)
    } else this.publish()
  }

  keepAgentTab(run: string, id: string) {
    const entry = this.entries.find(e => e.tab.id === id && e.agent === run)
    if (entry) delete entry.agent
  }

  openAgentTab(url: string, profile: string, scheduled: boolean, run: string) {
    if (!httpUrl(url) || this.disposed || this.tabsFor(profile).length >= this.limit) {
      throw new Error('无法新开任务标签，请检查地址、账号空间和标签数量')
    }
    if (!this.profiles.some(item => item.id === profile) || this.cleaning.has(profile)) {
      throw new Error('账号空间已切换，请在当前页面重新发起任务')
    }
    const tab = newTab(profile, url)
    if (scheduled) tab.scheduled = true
    this.insert(tab, this.entries.length, true, run)
    return tab.id
  }

  /** Only tabs of the Agent's own profile space are visible to it. */
  agentTabs(profile: string) {
    return this.entries
      .filter(entry => entry.tab.profile === profile)
      .map(entry => ({ id: entry.tab.id, title: entry.tab.title, url: entry.tab.url }))
  }

  /**
   * 应用内页面（书签、历史、下载记录、设置）只在应用界面里渲染，地址是
   * chengzi://downloads 这类形式，不是网页，Agent 想「打开下载页」时必须走这里。
   */
  agentOpenPage(profile: string, page: ManagementPage, run: string) {
    if (this.disposed || this.cleaning.has(profile)) {
      throw new Error('账号空间已切换，请在当前页面重新发起任务')
    }
    if (!this.profiles.some(item => item.id === profile)) {
      throw new Error('账号空间不存在，请在当前页面重新发起任务')
    }
    return this.showPage(profile, page, run)
  }

  /** 下载记录页是 chengzi://downloads，不是网页，Agent 直接读数据即可。 */
  agentDownloads(profile: string) {
    return this.downloads.state().filter(item => item.profile === profile)
  }

  /** 该账号空间的 Electron 会话，主进程侧下载要用它复用 Cookie。 */
  agentSession(profile: string) {
    this.requireProfile(profile)
    return this.sessionFor(profile)
  }

  private showPage(profile: string, page: ManagementPage, run?: string) {
    const existing = this.entries.find(e => e.tab.profile === profile && e.tab.page === page)
    if (existing) {
      if (run) this.lockAgentTab(run, existing.tab.id, profile)
      else this.activate(existing)
      return existing.tab.id
    }
    const tab = { ...newTab(profile), page, title: pageTitles[page] }
    if (run && this.tabsFor(profile).length >= this.limit) throw new Error('标签已达上限')
    this.insert(tab, this.entries.length, !!run, run)
    return tab.id
  }

  agentCloseTab(id: string, run: string) {
    const index = this.entries.findIndex(item => item.tab.id === id)
    if (index < 0) throw new Error('标签已关闭')
    if (this.entries[index].lockedBy !== run || this.entries[index].agent !== run) throw new Error('只能关闭本次任务创建的临时标签')
    this.close(index)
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

  /** Screenshots are written straight to the data directory, no dialog. */
  async saveAgentScreenshot(buffer: Buffer, label: string, format: 'png' | 'jpeg' | 'webp' = 'png') {
    const dir = join(this.directory, 'screenshots')
    await mkdir(dir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const name = label === '整页截图' ? 'full' : label === '元素截图' ? 'element' : 'viewport'
    const path = join(dir, `${name}-${stamp}.${format === 'jpeg' ? 'jpg' : format}`)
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
    if (!wc || !httpUrl(entry.tab.url)) throw new Error('请先打开要读取的网页')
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

  /** 把标签的静音状态对齐到所在空间的站点静音表；切到别的站点会恢复有声。 */
  private applyMute(entry: Entry): void {
    const key = site(entry.tab.url)
    const muted = !!key && this.muted.get(entry.tab.profile)?.has(key) === true
    entry.tab.muted = muted
    if (entry.view && !entry.view.webContents.isDestroyed()) entry.view.webContents.setAudioMuted(!!entry.tab.scheduled || muted)
  }

  private setMute(id: string, muted: boolean): void {
    const target = this.entries.find(e => e.tab.id === id)
    if (!target) throw new Error('标签已关闭')
    const key = site(target.tab.url)
    if (!key) throw new Error('请先打开网页')
    const set = this.muted.get(target.tab.profile) ?? new Set<string>()
    if (muted) set.add(key)
    else set.delete(key)
    if (set.size) this.muted.set(target.tab.profile, set)
    else this.muted.delete(target.tab.profile)
    for (const entry of this.entries) {
      if (entry.tab.profile === target.tab.profile && site(entry.tab.url) === key) this.applyMute(entry)
    }
    this.publish()
  }

  private closeWhere(match: (entry: Entry, index: number) => boolean, profile: string): void {
    const doomed = new Set(this.entries.filter((entry, index) => entry.tab.profile === profile && !entry.lockedBy && match(entry, index)))
    if (!doomed.size) return
    const activeIndex = this.entries.indexOf(this.active)
    const activeGone = doomed.has(this.active)
    for (let index = this.entries.length - 1; index >= 0; index--) {
      if (doomed.has(this.entries[index])) this.remove(index)
    }
    if (activeGone) this.selectNeighbor(profile, activeIndex)
    else this.publish()
  }

  private selectNeighbor(profile: string, index: number) {
    const next = this.entries.slice(index).find(e => e.tab.profile === profile) ??
      this.entries.findLast(e => e.tab.profile === profile)
    if (next) this.activate(next)
    else this.open('', profile)
  }

  private switchProfile(id: string) {
    this.requireProfile(id)
    if (this.pendingSpaces.has(id)) throw new Error('定时任务正在运行')
    const tabs = this.tabsFor(id)
    const selected = tabs.find(e => e.tab.selected) ?? tabs.at(-1)
    if (selected) {
      this.activate(selected)
    } else this.open('', id)
  }

  private requireProfile(id: string) {
    const profile = this.profiles.find(p => p.id === id)
    if (!profile) throw new Error('账号空间不存在')
    if (this.cleaning.has(id)) throw new Error('正在清理账号空间，请稍后重试')
    return profile
  }

  private updateProfile(action: Extract<BrowserAction, { type: 'profile' | 'create-profile' | 'edit-profile' }>) {
    const current = action.type === 'edit-profile' ? this.requireProfile(action.id) : undefined
    const name = typeof action.name === 'string' ? action.name.trim() : ''
    const color = action.type === 'profile' ? profileColors[this.profiles.length % profileColors.length] : action.color
    if (!name || name.length > 40) throw new Error('空间名称应为 1 到 40 个字符')
    if (!validColor(color)) throw new Error('空间颜色无效')
    if (this.profiles.some(p => p !== current && p.name === name)) throw new Error('空间名称已存在')
    const ephemeral = action.type === 'create-profile' && action.private === true
    const now = Date.now()
    const profile = current ? { ...current, name, color } : {
      id: `${ephemeral ? 'private' : 'p'}_${randomUUID().replaceAll('-', '')}`,
      private: ephemeral, name, color, createdAt: now, lastUsedAt: now
    }
    const next = current ? this.profiles.map(p => p === current ? profile : p) : [...this.profiles, profile]
    if (!profile.private) saveProfiles(this.file, next, this.pendingDeletes)
    this.profiles = next
    if (current) this.publish()
    else this.open('', profile.id)
  }

  private sessionFor(id: string): Session {
    const existing = this.sessions.get(id)
    if (existing) return existing.ses
    const ses = partition(id)
    const detach = this.downloads.attach(ses, id, () => !this.disposed && !this.cleaning.has(id))
    this.sessions.set(id, { ses, detach })
    return ses
  }

  private async cleanProfile(id: string, deleting: boolean) {
    if (deleting && id === defaultProfile) throw new Error('默认空间不可删除')
    const entries = this.entries.filter(e => e.tab.profile === id)
    if (deleting && (entries.length > 1 || entries[0]?.tab.url || entries[0]?.tab.page)) {
      throw new Error('请先关闭该空间的标签')
    }
    if (this.downloads.busy(id)) throw new Error('请先完成或取消该空间的下载')
    if (deleting && entries.length) {
      if (entries[0] === this.active) this.switchProfile(defaultProfile)
      this.remove(this.entries.indexOf(entries[0]))
    }
    const ses = this.sessionFor(id)
    // Tear down documents first: a live tab can otherwise write storage back on unload.
    for (const entry of entries) {
      this.destroy(entry)
      Object.assign(entry.tab, { back: false, forward: false, loading: false, error: undefined })
    }
    if (entries.length) this.publish()
    if (!isPrivate(id)) this.accounts.clear(id)
    await ses.closeAllConnections()
    await ses.clearStorageData()
    await ses.clearCache()
    await ses.clearAuthCache()
    await ses.clearData()
    if (!deleting) return

    const next = this.profiles.filter(p => p.id !== id)
    if (!isPrivate(id)) {
      saveProfiles(this.file, next, [...this.pendingDeletes, id])
      this.pendingDeletes.push(id)
    }
    this.profiles = next
    this.closed = this.closed.filter(saved => saved.tab.profile !== id)
    this.downloads.forget(id)
    this.muted.delete(id)
    this.sessions.get(id)?.detach()
    this.sessions.delete(id)
    this.save()
    this.publish()
    if (!isPrivate(id)) removePartition(this.file, id)
  }

  dispose(): Promise<void> {
    return this.shutdown ??= this.finish()
  }

  private async finish() {
    this.disposed = true
    clearTimeout(this.timer)
    this.downloads.dispose()
    for (const entry of this.entries) this.destroy(entry)
    await Promise.allSettled(this.cleaning.values())
    this.save()
    const results = await Promise.allSettled([...this.sessions].map(async ([id, { ses, detach }]) => {
      detach()
      if (isPrivate(id)) {
        await ses.clearData()
        return
      }
      ses.flushStorageData()
      await ses.cookies.flushStore()
    }))
    this.sessions.clear()
    const clean = results.every(r => r.status === 'fulfilled')
    if (!clean) console.warn('部分账号空间未能完成退出清理')
    saveProfiles(this.file, this.profiles, this.pendingDeletes, clean)
  }

  private send(channel: 'state' | 'visit' | 'found', value: BrowserState | Site | { index: number; count: number }): void {
    if (!this.disposed && !this.win.isDestroyed() && !this.win.webContents.isDestroyed()) {
      this.win.webContents.send(channel, value)
    }
  }

  private publish(changed?: Entry): void {
    if (this.disposed || (changed && this.pendingSpaces.has(changed.tab.profile))) return
    this.layout()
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
    const { view, tab, pending } = this.active
    const next = this.area && !pending && !tab.error && tab.url ? view : undefined
    if (this.attached && this.attached !== next) this.detach(this.attached)
    if (!next || !this.area) return
    if (this.active.lockedBy) {
      // 分离的视图没有合成帧。让 Chromium 在窗口左侧之外渲染，保持任务原有视口。
      const { width, height } = next.getBounds()
      next.setBounds({ x: -width - 1, y: 0, width, height })
      if (next.webContents.isFocused()) this.win.webContents.focus()
    } else next.setBounds(this.area)
    if (this.attached !== next) {
      this.win.contentView.addChildView(next)
      next.setVisible(true)
      this.attached = next
    }
  }

  private detach(view: WebContentsView): void {
    this.attached = undefined
    if (!this.win.isDestroyed()) {
      const focused = !view.webContents.isDestroyed() && view.webContents.isFocused()
      view.setVisible(false)
      this.win.contentView.removeChildView(view)
      if (focused && !this.win.webContents.isDestroyed()) this.win.webContents.focus()
    }
  }

  private destroy(entry: Entry): void {
    const view = entry.view
    if (!view) return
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
    if (entry.tab.scheduled) {
      delete entry.tab.scheduled
      if (entry.view) this.bindShortcuts(entry.view.webContents)
      this.applyMute(entry)
    }
    for (const other of this.tabsFor(entry.tab.profile)) delete other.tab.selected
    entry.tab.selected = true
    this.active = entry
    entry.lastUsed = this.serial++
    const profile = this.profiles.find(p => p.id === entry.tab.profile)!
    profile.lastUsedAt = Date.now()
    if (!entry.view && entry.tab.url && !entry.tab.error && !this.cleaning.has(profile.id)) this.load(entry, entry.tab.url)
    else this.publish()
  }

  private open(raw: string, profile: string, background = false, after?: string): void {
    this.requireProfile(profile)
    const url = raw === '' ? '' : pageUrl(raw)
    if (url === undefined) throw new Error('不支持的地址，仅允许不含账号密码的 HTTP 或 HTTPS 地址')
    const existing = url && this.entries.find(e => e.tab.url === url && e.tab.profile === profile && !e.lockedBy)
    if (existing) {
      if (!background) this.activate(existing)
      return
    }
    // 「在右侧新增标签页」把新标签插到指定标签之后；否则追加到末尾。
    const at = after ? this.entries.findIndex(e => e.tab.profile === profile && e.tab.id === after) : -1
    this.insert(newTab(profile, url), at >= 0 ? at + 1 : this.entries.length, background)
  }

  private evictionCandidate(profile: string): Entry | undefined {
    const tabs = this.tabsFor(profile)
    if (tabs.length < this.limit) return
    const candidates = tabs.filter(e => !e.holds && !e.lockedBy)
    if (!candidates.length) throw new Error(`标签已达上限（${this.limit}）且都在使用，请等待任务结束或手动关闭标签`)
    return candidates.reduce((a, b) => a.lastUsed < b.lastUsed ? a : b)
  }

  private entry(tab: Tab): Entry {
    return { tab, lastUsed: this.serial++, doc: randomUUID(), holds: 0 }
  }

  private insert(tab: Tab, index: number, background = false, run?: string): void {
    const oldest = this.evictionCandidate(tab.profile)
    if (oldest) this.remove(this.entries.indexOf(oldest))
    const entry = this.entry(tab)
    entry.agent = run
    entry.lockedBy = run
    this.entries.splice(index, 0, entry)
    if (!background) this.activate(entry)
    else if (tab.url) this.load(entry, tab.url)
    else this.publish(entry)
  }

  private remove(index: number, remember = true): Entry {
    const [entry] = this.entries.splice(index, 1)
    const { profile, url, title, favicon, page } = entry.tab
    if (remember && !entry.tab.scheduled && !isPrivate(profile)) {
      const position = this.entries.slice(0, index).filter(e => e.tab.profile === profile).length
      this.closed.push({ index: position, tab: { ...newTab(profile, url), title, favicon, page } })
      if (this.closed.filter(s => s.tab.profile === profile).length > 25) {
        this.closed.splice(this.closed.findIndex(s => s.tab.profile === profile), 1)
      }
    }
    this.destroy(entry)
    return entry
  }

  private close(index: number): void {
    const entry = this.remove(index)
    if (this.active === entry) this.selectNeighbor(entry.tab.profile, index)
    else this.publish()
  }

  private load(entry: Entry, url: string): void {
    const { tab } = entry
    this.requireProfile(tab.profile)
    if (entry.view?.webContents.isCrashed()) this.destroy(entry)
    if (!entry.view) entry.view = this.createView(entry)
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
    // 主动 load 一定是新文档（即使 URL 相同，例如刷新）
    entry.doc = randomUUID()
    this.publish(entry)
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
    entry.pending = false
    entry.tab.error = message
    entry.tab.loading = false
    this.publish(entry)
  }

  private createView(entry: Entry): WebContentsView {
    const { tab } = entry
    const ses = this.sessionFor(tab.profile)
    const accounts = !isPrivate(tab.profile) && !tab.scheduled
    const view = new WebContentsView({
      webPreferences: {
        preload: accounts ? join(__dirname, '../preload/accounts.cjs') : undefined,
        session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false,
        webviewTag: false, webSecurity: true, allowRunningInsecureContent: false,
        navigateOnDragDrop: false
      }
    })
    view.setVisible(false)
    if (entry.lockedBy) this.prepareTaskView(view)
    const wc = view.webContents
    if (entry.tab.muted || entry.tab.scheduled) wc.setAudioMuted(true)
    const live = () => !this.disposed && entry.view === view && !wc.isDestroyed()
    if (accounts) this.accounts.bind(view, tab.profile, () =>
      live() && entry === this.active && this.visible === view && !entry.pending && !tab.error &&
      !this.cleaning.has(tab.profile) ? entry.doc : undefined)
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
    // 网页自身发起的跳转仍只放行 http(s)：view-source 只由右键菜单、地址栏和恢复标签发起。
    const filter = (event: { url: string; preventDefault(): void }) => {
      if (!httpUrl(event.url)) event.preventDefault()
    }
    wc.on('will-navigate', filter)
    wc.on('will-frame-navigate', filter)
    wc.on('will-redirect', filter)
    wc.setWindowOpenHandler(({ url, disposition }) => {
      const run = entry.lockedBy
      if (httpUrl(url)) {
        setImmediate(() => {
          if (!live() || run !== entry.lockedBy) return
          // 定时网页的新窗口链接留在任务标签内，不切换用户的前台页面。
          if (tab.scheduled) {
            this.load(entry, url)
            return
          }
          // A site opening popups must never evict the user's tabs.
          if (this.tabsFor(tab.profile).length < this.limit) {
            if (run) this.openAgentTab(url, tab.profile, false, run)
            else this.open(url, tab.profile, disposition === 'background-tab' || tab.profile !== this.active.tab.profile)
          }
        })
      }
      return { action: 'deny' }
    })
    const history = () => {
      tab.back = wc.navigationHistory.canGoBack()
      tab.forward = wc.navigationHistory.canGoForward()
    }
    const visit = () => {
      if (!isPrivate(tab.profile) && !tab.error && tab.url && !isSource(tab.url) && tab.url === wc.getURL()) {
        this.send('visit', {
          title: tab.title, url: tab.url, time: Date.now(), profile: tab.profile, favicon: tab.favicon
        })
      }
    }
    const commit = (raw: string, sameDocument: boolean) => {
      if (!live()) return
      // 源代码页的 did-navigate 回报的是内层 http 地址，真实地址以 getURL 为准
      const url = pageUrl(wc.getURL()) ?? httpUrl(raw)
      // 同文档路由切换不换文档代号：ref 仍然有效，任务不该被判死
      if (!sameDocument) entry.doc = randomUUID()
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
      this.publish(entry)
      if (sameDocument) visit()
    }
    wc.on('did-start-navigation', event => {
      if (!live() || !event.isMainFrame) return
      if (event.isSameDocument || !pageUrl(event.url)) return
      // 跨文档导航一开始就换代号：新文档还没 commit 的这段时间里，旧 ref 必须失效
      entry.doc = randomUUID()
      if (entry.activity) delete entry.activity.target
      entry.consoleCounts = { warnings: 0, errors: 0 }
      tab.loading = true
      if (tab.error) entry.pending = true
      tab.error = undefined
      this.publish(entry)
    })
    wc.on('did-navigate', (_event, url) => commit(url, false))
    wc.on('did-navigate-in-page', (_event, url, main) => {
      if (main) commit(url, true)
    })
    wc.on('did-finish-load', () => {
      if (!live() || tab.error || wc.getURL() !== tab.url) return
      tab.title = isSource(tab.url) ? urlTitle(tab.url)
        : wc.getTitle().trim().slice(0, 512) || tab.title
      visit()
    })
    wc.on('did-stop-loading', () => {
      if (!live()) return
      entry.pending = false
      tab.loading = false
      if (!tab.error) {
        const actual = pageUrl(wc.getURL())
        if (actual) {
          tab.url = actual
          tab.title = isSource(actual) ? urlTitle(actual)
            : wc.getTitle().trim().slice(0, 512) || urlTitle(actual)
        } else tab.error = '网页未加载，请重试'
      }
      history()
      this.publish(entry)
    })
    wc.on('did-fail-load', (_event, code, description, raw, main) => {
      if (!live() || !main || code === -3) return
      const url = pageUrl(raw)
      // 源代码页失败时事件回报的是内层地址，别把 view-source: 前缀丢掉。
      if (url && !(isSource(tab.url) && tab.url === `view-source:${url}`)) tab.url = url
      history()
      this.fail(entry, `网页加载失败（${description || code}）`)
    })
    wc.on('page-title-updated', (_event, title) => {
      if (!live() || tab.error || wc.getURL() !== tab.url || isSource(tab.url)) return
      tab.title = title.trim().slice(0, 512) || urlTitle(tab.url)
      this.publish(entry)
    })
    wc.on('page-favicon-updated', (_event, urls) => {
      // The shell's <img> uses a persistent session, never request private favicons there.
      if (!live() || isPrivate(tab.profile) || tab.error || wc.getURL() !== tab.url || isSource(tab.url)) return
      tab.favicon = urls.map(httpUrl).find(Boolean)
      this.publish(entry)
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
      entry.view = undefined
      if (this.attached === view) this.detach(view)
      this.fail(entry, '网页已关闭，请重新加载')
    })
    wc.on('context-menu', (_event, params) => {
      if (!live() || this.visible !== view) return
      const items: MenuItemConstructorOptions[] = []
      const link = httpUrl(params.linkURL)
      if (link) items.push({ label: '在新标签页中打开链接', click: () => {
        if (live()) void this.act({ type: 'open', url: link, profile: tab.profile }).catch(error =>
          dialog.showMessageBox(this.win, { message: error.message }))
      } })
      if (params.isEditable) items.push({ label: '剪切', role: 'cut', enabled: params.editFlags.canCut })
      if (params.editFlags.canCopy) items.push({ label: '复制', role: 'copy' })
      if (params.isEditable) items.push({ label: '粘贴', role: 'paste', enabled: params.editFlags.canPaste })
      if (items.length) items.push({ type: 'separator' })
      const page = tab.url && !tab.error && !isSource(tab.url)
      items.push(
        { label: '后退', enabled: tab.back, click: () => this.act({ type: 'back' }) },
        { label: '前进', enabled: tab.forward, click: () => this.act({ type: 'forward' }) },
        { label: '重新加载', click: () => this.act({ type: 'reload' }) }
      )
      // 源代码页没有可检查的 DOM，检查与查看源代码对它也不适用。
      if (page) {
        const run = (task: () => void) => () => {
          try { task() } catch (error) {
            void dialog.showMessageBox(this.win, { message: (error as Error).message })
          }
        }
        items.push(
          { type: 'separator' },
          { label: '打印…', click: run(() => this.printPage()) },
          { label: '查看网页源代码', click: run(() => this.viewSource()) },
          { label: '检查', click: run(() => this.inspect(params.x, params.y)) }
        )
      }
      Menu.buildFromTemplate(items).popup({ window: this.win })
    })
    return view
  }
}
