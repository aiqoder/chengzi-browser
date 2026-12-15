import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dialog, Menu, session, WebContentsView } from 'electron'
import type { BrowserWindow, MenuItemConstructorOptions, Session, WebContents } from 'electron'
import { defaultProfile, isPrivate, pageTitles, profileColors, type ManagementPage } from '../shared/browser-extra'
import type { BrowserAction, BrowserState, Page, Rect, Site, Tab } from '../shared/types'
import { Downloads } from './browser-downloads'
import { readPage } from './browser-page'
import { partitionName, removePartition, saveProfiles, validColor, type Profile } from './browser-profiles'
import { httpUrl, isSource, newTab, pageUrl, restoreTabs, saveTabs, urlTitle } from './browser-store'

interface Entry {
  tab: Tab
  view?: WebContentsView
  consoleCounts?: { warnings: number; errors: number }
  lastUsed: number
  holds: number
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

export class Browser {
  private readonly file: string
  private profiles: Profile[]
  private readonly pendingDeletes: string[]
  private readonly entries: Entry[]
  private closed: { tab: Tab; index: number }[] = []
  private readonly sessions = new Map<string, { ses: Session; detach: () => void }>()
  private readonly cleaning = new Map<string, Promise<void>>()
  private readonly downloads: Downloads
  private readonly limit: number
  private serial = 0
  private active: Entry
  private visible?: WebContentsView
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
    this.downloads = new Downloads(join(directory, 'downloads'), () => this.send('state', this.state()))
    const saved = restoreTabs(this.file)
    const limit = Number(process.env.CHENGZI_MAX_TABS)
    this.limit = Number.isSafeInteger(limit) && limit > 0 ? limit : 16
    this.profiles = saved.profiles
    this.pendingDeletes = saved.pending
    saveProfiles(this.file, this.profiles, this.pendingDeletes)
    if (saved.unclean) {
      this.win.once('ready-to-show', () => {
        void dialog.showMessageBox(this.win, { message: '上次浏览器未正常退出，如网站登录失效，请重新登录。' })
      })
    }
    this.entries = saved.tabs.map(tab => this.entry(tab))
    this.active = this.entries.find(e => e.tab.id === saved.active)!
    while (this.entries.length > this.limit) this.remove(this.entries[0] === this.active ? 1 : 0)
    this.activate(this.active)
  }

  state(): BrowserState {
    return {
      tabs: this.entries.map(e => ({
        ...e.tab, zoom: e === this.active && e.view && !e.view.webContents.isDestroyed()
          ? Math.round(e.view.webContents.getZoomFactor() * 100) : undefined
      })),
      active: this.active.tab.id,
      closed: this.closed.filter(s => s.tab.profile === this.active.tab.profile && s.tab.url)
        .reverse().slice(0, 5).map(s => ({ ...s.tab })),
      profiles: this.profiles.map(p => ({ ...p })),
      downloads: this.downloads.state()
    }
  }

  // Multiple read-only requests can hold the same entry. Manual close still wins.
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
    if (['navigate', 'back', 'forward', 'reload', 'stop', 'find', 'zoom'].includes(action.type)) {
      entry.lastUsed = this.serial++
    }
    switch (action.type) {
      case 'profile':
      case 'create-profile':
      case 'edit-profile':
        this.updateProfile(action)
        break
      case 'clear-profile':
      case 'delete-profile': {
        if (action.confirmed !== true) throw new Error('请先确认操作')
        this.requireProfile(action.id)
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
        const source = this.entries.find(e => e.tab.id === action.tab)
        if (!source) throw new Error('来源标签已关闭')
        const release = this.protect([action.tab])
        try { this.open(source.tab.url, action.profile) } finally { release() }
        break
      }
      case 'open':
        this.open(action.url ?? '', action.profile ?? entry.tab.profile)
        break
      case 'navigate': {
        const url = pageUrl(action.url)
        if (!url) throw new Error('不支持的地址，仅允许不含账号密码的 HTTP 或 HTTPS 地址')
        this.load(entry, url)
        break
      }
      case 'switch': {
        const target = this.entries.find(e => e.tab.id === action.id)
        if (target) this.activate(target)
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
          this.closed.findIndex(s => s.tab.id === action.id && s.tab.profile === entry.tab.profile) : this.closed.length - 1
        const saved = this.closed[index]
        if (saved) {
          this.requireProfile(saved.tab.profile)
          this.evictionCandidate()
          this.closed.splice(index, 1)
          this.insert(saved.tab, saved.index)
        }
        break
      }
      case 'move': {
        const from = this.entries.findIndex(e => e.tab.id === action.id)
        if (from < 0 || !Number.isInteger(action.index)) return
        const [moving] = this.entries.splice(from, 1)
        this.entries.splice(Math.max(0, action.index), 0, moving)
        this.publish()
        break
      }
      case 'back':
        if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
        break
      case 'forward':
        if (wc?.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
        break
      case 'reload':
        if (entry.tab.url && (entry.tab.error || !wc)) this.load(entry, entry.tab.url)
        else wc?.reload()
        break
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
    if (!view || view !== this.visible || tab.id !== id || view.webContents.isDestroyed()) return ''
    // 源代码页没有可捕获的合成帧，直接退回无背景。
    if (isSource(tab.url)) return ''
    const frame = await view.webContents.capturePage()
    if (view !== this.visible || this.active.doc !== doc || frame.isEmpty()) return ''
    return `data:image/jpeg;base64,${frame.toJPEG(90).toString('base64')}`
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

  /**
   * 截图、录屏、改视口这类操作只能落在窗口里真正渲染的那个标签上。
   * 任务绑定的标签在后台时，把它切到前台并如实告诉调用方切过。
   */
  agentFocus(id: string) {
    const entry = this.entries.find(item => item.tab.id === id)
    if (!entry) throw new Error('标签已关闭，请在目标页面重新发起任务')
    const switched = entry !== this.active
    if (switched) this.activate(entry)
    return { switched }
  }

  /**
   * 真正改视口尺寸。Electron 下 CDP 的 Emulation.setDeviceMetricsOverride
   * 只对 deviceScaleFactor 生效，width/height 会被忽略，所以视口仿真
   * 只能落到 BrowserWindow 上。用 setContentSize 直接定内容区，
   * 不必去推算侧栏/工具栏/边框的差值。
   * 窗口只有一个，所以改尺寸必然作用在窗口当前显示的标签上：
   * 任务标签在后台时先把它切到前台，不让尺寸改动落到别人的页面上。
   */
  agentResize(id: string, width: number, height: number) {
    const entry = this.entries.find(item => item.tab.id === id)
    if (!entry) throw new Error('标签已关闭，请在目标页面重新发起任务')
    const focused = this.agentFocus(id)
    const win = this.win
    if (!win || win.isDestroyed()) throw new Error('窗口不可用')
    win.setContentSize(
      Math.min(8000, Math.max(200, Math.round(width))),
      Math.min(8000, Math.max(200, Math.round(height)))
    )
    // 窗口尺寸变了，WebContentsView 的 bounds 必须跟着重算，否则页面不会重排
    if (this.area) this.bounds(this.area)
    const [contentWidth, contentHeight] = win.getContentSize()
    const [windowWidth, windowHeight] = win.getSize()
    return {
      requested: { width, height },
      content: { width: contentWidth, height: contentHeight },
      window: { width: windowWidth, height: windowHeight },
      ...(focused.switched && { notice: '任务标签已切到前台，改视口会同时改变窗口尺寸' })
    }
  }

  openAgentTab(url: string, profile: string) {
    if (!httpUrl(url) || this.disposed || this.entries.length >= this.limit) {
      throw new Error('无法新开任务标签，请检查地址、账号空间和标签数量')
    }
    if (!this.profiles.some(item => item.id === profile) || this.cleaning.has(profile)) {
      throw new Error('账号空间已切换，请在当前页面重新发起任务')
    }
    const tab = newTab(profile, url)
    this.insert(tab, this.entries.length)
    return tab.id
  }

  /** Only tabs of the Agent's own profile space are visible to it. */
  agentTabs(profile: string) {
    return this.entries
      .filter(entry => entry.tab.profile === profile)
      .map(entry => ({ id: entry.tab.id, title: entry.tab.title, url: entry.tab.url }))
  }

  agentSelectTab(id: string) {
    const entry = this.entries.find(item => item.tab.id === id)
    if (!entry) throw new Error('标签已关闭，请重新查看标签列表')
    this.activate(entry)
  }

  /**
   * 应用内页面（书签、历史、下载记录、设置）只在应用界面里渲染，地址是
   * chengzi://downloads 这类形式，不是网页，Agent 想「打开下载页」时必须走这里。
   */
  agentOpenPage(profile: string, page: ManagementPage) {
    if (this.disposed || this.cleaning.has(profile)) {
      throw new Error('账号空间已切换，请在当前页面重新发起任务')
    }
    if (!this.profiles.some(item => item.id === profile)) {
      throw new Error('账号空间不存在，请在当前页面重新发起任务')
    }
    return this.showPage(profile, page)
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

  private showPage(profile: string, page: ManagementPage) {
    const existing = this.entries.find(e => e.tab.profile === profile && e.tab.page === page)
    if (existing) {
      this.activate(existing)
      return existing.tab.id
    }
    const tab = { ...newTab(profile), page, title: pageTitles[page] }
    this.insert(tab, this.entries.length)
    return tab.id
  }

  agentCloseTab(id: string) {
    const index = this.entries.findIndex(item => item.tab.id === id)
    if (index < 0) throw new Error('标签已关闭')
    const { profile } = this.entries[index].tab
    this.close(index)
    // 关闭当前标签会把相邻标签拉到前面，可能属于别的账号空间：切回本空间的标签
    if (this.active.tab.profile !== profile) {
      const same = this.entries.find(item => item.tab.profile === profile)
      if (same) this.activate(same)
    }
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
    if (!current) this.evictionCandidate()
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
    if (deleting && entries.length) throw new Error('请先关闭该空间的标签')
    if (this.downloads.busy(id)) throw new Error('请先完成或取消该空间的下载')
    const ses = this.sessionFor(id)
    // Tear down documents first: a live tab can otherwise write storage back on unload.
    for (const entry of entries) {
      this.destroy(entry)
      Object.assign(entry.tab, { back: false, forward: false, loading: false, error: undefined })
    }
    if (entries.length) this.publish()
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
    this.sessions.get(id)?.detach()
    this.sessions.delete(id)
    saveTabs(this.file, this.state())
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
    saveTabs(this.file, this.state())
    const results = await Promise.allSettled([...this.sessions].map(async ([id, { ses, detach }]) => {
      detach()
      if (isPrivate(id)) {
        await ses.clearData()
        return
      }
      await ses.flushStorageData()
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

  private publish(): void {
    if (this.disposed) return
    this.layout()
    this.send('state', this.state())
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = undefined
        saveTabs(this.file, this.state())
      }, 200)
    }
  }

  private layout(): void {
    if (this.win.isDestroyed()) return
    // Never show a previous document under the address of a pending load.
    const { view, tab, pending } = this.active
    const next = this.area && !pending && !tab.error && tab.url ? view : undefined
    if (this.visible && this.visible !== next) this.detach(this.visible)
    if (!next || !this.area) return
    next.setBounds(this.area)
    if (this.visible !== next) {
      this.win.contentView.addChildView(next)
      next.setVisible(true)
      this.visible = next
    }
  }

  private detach(view: WebContentsView): void {
    this.visible = undefined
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
    if (this.visible === view) this.detach(view)
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false })
  }

  private activate(entry: Entry): void {
    if (this.active !== entry && this.active.find !== undefined) {
      this.active.view?.webContents.stopFindInPage('clearSelection')
      this.active.find = undefined
      this.send('found', { index: 0, count: 0 })
    }
    this.active = entry
    entry.lastUsed = this.serial++
    const profile = this.profiles.find(p => p.id === entry.tab.profile)!
    profile.lastUsedAt = Date.now()
    if (!entry.view && entry.tab.url && !entry.tab.error && !this.cleaning.has(profile.id)) this.load(entry, entry.tab.url)
    else this.publish()
  }

  private open(raw: string, profile: string, background = false): void {
    this.requireProfile(profile)
    const url = raw === '' ? '' : pageUrl(raw)
    if (url === undefined) throw new Error('不支持的地址，仅允许不含账号密码的 HTTP 或 HTTPS 地址')
    const existing = url && this.entries.find(e => e.tab.url === url && e.tab.profile === profile)
    if (existing) {
      if (!background) this.activate(existing)
      return
    }
    this.insert(newTab(profile, url), this.entries.length, background)
  }

  private evictionCandidate(): Entry | undefined {
    if (this.entries.length < this.limit) return
    const candidates = this.entries.filter(e => !e.holds)
    if (!candidates.length) throw new Error(`标签已达上限（${this.limit}）且都在使用，请等待任务结束或手动关闭标签`)
    return candidates.reduce((a, b) => a.lastUsed < b.lastUsed ? a : b)
  }

  private entry(tab: Tab): Entry {
    return { tab, lastUsed: this.serial++, doc: randomUUID(), holds: 0 }
  }

  private insert(tab: Tab, index: number, background = false): void {
    const oldest = this.evictionCandidate()
    if (oldest) this.remove(this.entries.indexOf(oldest))
    const entry = this.entry(tab)
    this.entries.splice(index, 0, entry)
    if (background && tab.url) this.load(entry, tab.url)
    else this.activate(entry)
  }

  private remove(index: number): Entry {
    const [entry] = this.entries.splice(index, 1)
    const { profile, url, title, favicon, page } = entry.tab
    if (!isPrivate(profile)) {
      this.closed.push({ index, tab: { ...newTab(profile, url), title, favicon, page } })
      if (this.closed.length > 25) this.closed.shift()
    }
    this.destroy(entry)
    return entry
  }

  private close(index: number): void {
    const entry = this.remove(index)
    if (!this.entries.length) this.insert(newTab(entry.tab.profile), 0)
    else if (this.active === entry) this.activate(this.entries[index] ?? this.entries[index - 1])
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
    entry.pending = false
    entry.tab.error = message
    entry.tab.loading = false
    this.publish()
  }

  private createView(entry: Entry): WebContentsView {
    const { tab } = entry
    const ses = this.sessionFor(tab.profile)
    const view = new WebContentsView({
      webPreferences: {
        session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false,
        webviewTag: false, webSecurity: true, allowRunningInsecureContent: false,
        navigateOnDragDrop: false
      }
    })
    view.setVisible(false)
    const wc = view.webContents
    const live = () => !this.disposed && entry.view === view && !wc.isDestroyed()
    entry.consoleCounts = { warnings: 0, errors: 0 }
    wc.on('console-message', details => {
      if (!live() || !entry.consoleCounts || details.frame !== wc.mainFrame) return
      if (details.level === 'warning') entry.consoleCounts.warnings++
      if (details.level === 'error') entry.consoleCounts.errors++
    })
    this.bindShortcuts(wc)
    wc.on('before-input-event', () => {
      if (live() && entry === this.active) entry.lastUsed = this.serial++
    })
    // 网页自身发起的跳转仍只放行 http(s)：view-source 只由右键菜单、地址栏和恢复标签发起。
    const filter = (event: { url: string; preventDefault(): void }) => {
      if (!httpUrl(event.url)) event.preventDefault()
    }
    wc.on('will-navigate', filter)
    wc.on('will-frame-navigate', filter)
    wc.on('will-redirect', filter)
    wc.setWindowOpenHandler(({ url, disposition }) => {
      if (httpUrl(url)) {
        setImmediate(() => {
          // A site opening popups must never evict the user's tabs.
          if (live() && this.entries.length < this.limit) {
            this.open(url, tab.profile, disposition === 'background-tab')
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
      }
      history()
      this.publish()
      if (sameDocument) visit()
    }
    wc.on('did-start-navigation', event => {
      if (!live() || !event.isMainFrame) return
      if (event.isSameDocument || !pageUrl(event.url)) return
      // 跨文档导航一开始就换代号：新文档还没 commit 的这段时间里，旧 ref 必须失效
      entry.doc = randomUUID()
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
      this.publish()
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
      this.publish()
    })
    wc.on('page-favicon-updated', (_event, urls) => {
      // The shell's <img> uses a persistent session, never request private favicons there.
      if (!live() || isPrivate(tab.profile) || tab.error || wc.getURL() !== tab.url || isSource(tab.url)) return
      tab.favicon = urls.map(httpUrl).find(Boolean)
      this.publish()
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
      if (this.visible === view) this.detach(view)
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
