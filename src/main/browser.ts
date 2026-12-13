import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dialog, Menu, session, WebContentsView } from 'electron'
import type { BrowserWindow, MenuItemConstructorOptions, Session, WebContents } from 'electron'
import { defaultProfile, isPrivate, pageTitles, profileColors } from '../shared/browser-extra'
import type { BrowserAction, BrowserState, Page, Rect, Site, Tab } from '../shared/types'
import { Downloads } from './browser-downloads'
import { readPage } from './browser-page'
import { partitionName, removePartition, saveProfiles, validColor, type Profile } from './browser-profiles'
import { httpUrl, newTab, restoreTabs, saveTabs } from './browser-store'

interface Entry {
  tab: Tab
  view?: WebContentsView
  consoleCounts?: { warnings: number; errors: number }
  lastUsed: number
  holds: number
  revision: number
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
    directory: string,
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
    this.entries = saved.tabs.map(tab => ({ tab, lastUsed: this.serial++, revision: 0, holds: 0 }))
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
        const existing = this.entries.find(e => e.tab.profile === entry.tab.profile && e.tab.page === page)
        if (existing) this.activate(existing)
        else this.insert({ ...newTab(entry.tab.profile), page, title: pageTitles[page] }, this.entries.length)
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
        const url = httpUrl(action.url)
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

  // The native view sits above the shell. Keep a transient backdrop while a
  // toolbar popup covers it, never returning a frame from a different document.
  async preview(id: string) {
    const { tab, view, revision } = this.active
    if (!view || view !== this.visible || tab.id !== id || view.webContents.isDestroyed()) return ''
    const frame = await view.webContents.capturePage()
    if (view !== this.visible || this.active.revision !== revision || frame.isEmpty()) return ''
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

  // Only the main process can resolve an Agent target. A model never supplies
  // a tab id, WebContents id, profile or a debugging endpoint.
  agentTarget(id: string, profile: string) {
    const { tab, revision, view, consoleCounts } = this.active
    if (this.disposed || tab.id !== id || tab.profile !== profile || this.cleaning.has(profile)) {
      throw new Error('目标标签或账号空间已切换，请在目标页面重新发起任务')
    }
    const wc = view?.webContents
    return { revision, url: tab.url, wc, consoleCounts: { ...consoleCounts },
      ready: !!wc && !wc.isDestroyed() && !tab.error && !tab.loading && !wc.isLoadingMainFrame() &&
        wc.getURL() === tab.url && !!httpUrl(tab.url) }
  }

  openAgentTab(url: string, profile: string) {
    if (!httpUrl(url) || this.disposed || this.active.tab.profile !== profile || this.entries.length >= this.limit) {
      throw new Error('无法新开任务标签，请检查地址、账号空间和标签数量')
    }
    const tab = newTab(profile, url)
    this.insert(tab, this.entries.length)
    return tab.id
  }

  async confirmAgent(origin: string, operation: string, signal: AbortSignal) {
    const { response } = await dialog.showMessageBox(this.win, {
      type: 'question', message: `允许浏览器 Agent 操作 ${origin}？`,
      detail: operation.replace(/[\u202a-\u202e\u2066-\u2069]/g, ''),
      buttons: ['取消', '执行'], defaultId: 0, cancelId: 0, signal
    })
    return response === 1
  }

  async saveAgentScreenshot(wc: WebContents, check: () => void) {
    const frame = await wc.capturePage()
    check()
    if (frame.isEmpty()) throw new Error('当前网页无法截图')
    const result = await dialog.showSaveDialog(this.win, {
      title: '保存当前网页可见区域', defaultPath: '网页截图.png',
      filters: [{ name: 'PNG', extensions: ['png'] }]
    })
    check()
    if (result.canceled || !result.filePath) return false
    if (!/\.png$/i.test(result.filePath)) throw new Error('截图仅支持保存为 PNG')
    await writeFile(result.filePath, frame.toPNG()).catch(() => { throw new Error('截图保存失败') })
    return true
  }

  async read(id: string, expectedUrl: string): Promise<Page> {
    const entry = this.entries.find(e => e.tab.id === id)
    const wc = entry?.view?.webContents
    if (!entry) throw new Error('提问时的标签已关闭，请打开网页后重新提问')
    if (!wc || !httpUrl(expectedUrl)) throw new Error('请先打开要读取的网页')
    entry.lastUsed = this.serial++
    const revision = entry.revision
    const check = () => {
      if (this.disposed || entry.view?.webContents !== wc || wc.isDestroyed() ||
          entry.tab.error || entry.tab.loading || wc.isLoadingMainFrame() ||
          entry.revision !== revision || entry.tab.url !== expectedUrl || wc.getURL() !== expectedUrl) {
        throw new Error('页面正在加载或已变化，请在目标网页加载完成后重新提问')
      }
    }
    check()
    const page = await readPage(wc, expectedUrl)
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
    const url = raw === '' ? '' : httpUrl(raw)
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

  private insert(tab: Tab, index: number, background = false): void {
    const oldest = this.evictionCandidate()
    if (oldest) this.remove(this.entries.indexOf(oldest))
    const entry: Entry = { tab, lastUsed: this.serial++, revision: 0, holds: 0 }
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
      tab.title = new URL(url).hostname
      tab.favicon = undefined
    }
    tab.url = url
    tab.error = undefined
    tab.loading = true
    entry.pending = true
    entry.revision++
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
      if (!isPrivate(tab.profile) && !tab.error && tab.url && tab.url === wc.getURL()) {
        this.send('visit', {
          title: tab.title, url: tab.url, time: Date.now(), profile: tab.profile, favicon: tab.favicon
        })
      }
    }
    const commit = (raw: string, sameDocument: boolean) => {
      if (!live()) return
      const url = httpUrl(raw)
      entry.revision++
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
        tab.title = new URL(url).hostname
      }
      history()
      this.publish()
      if (sameDocument) visit()
    }
    wc.on('did-start-navigation', event => {
      if (!live() || !event.isMainFrame) return
      entry.revision++
      if (event.isSameDocument || !httpUrl(event.url)) return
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
      tab.title = wc.getTitle().trim().slice(0, 512) || tab.title
      visit()
    })
    wc.on('did-stop-loading', () => {
      if (!live()) return
      entry.pending = false
      tab.loading = false
      if (!tab.error) {
        const actual = httpUrl(wc.getURL())
        if (actual) {
          tab.url = actual
          tab.title = wc.getTitle().trim().slice(0, 512) || new URL(actual).hostname
        } else tab.error = '网页未加载，请重试'
      }
      history()
      this.publish()
    })
    wc.on('did-fail-load', (_event, code, description, raw, main) => {
      if (!live() || !main || code === -3) return
      const url = httpUrl(raw)
      if (url) tab.url = url
      history()
      this.fail(entry, `网页加载失败（${description || code}）`)
    })
    wc.on('page-title-updated', (_event, title) => {
      if (!live() || tab.error || wc.getURL() !== tab.url) return
      tab.title = title.trim().slice(0, 512) || new URL(tab.url).hostname
      this.publish()
    })
    wc.on('page-favicon-updated', (_event, urls) => {
      // The shell's <img> uses a persistent session, never request private favicons there.
      if (!live() || isPrivate(tab.profile) || tab.error || wc.getURL() !== tab.url) return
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
      items.push(
        { label: '后退', enabled: tab.back, click: () => this.act({ type: 'back' }) },
        { label: '前进', enabled: tab.forward, click: () => this.act({ type: 'forward' }) },
        { label: '重新加载', click: () => this.act({ type: 'reload' }) }
      )
      Menu.buildFromTemplate(items).popup({ window: this.win })
    })
    return view
  }
}
