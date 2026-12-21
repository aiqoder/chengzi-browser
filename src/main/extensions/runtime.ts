import { ipcMain, webContents, type BrowserWindow, type Extension, type Session } from 'electron'
import { ExtensionAlarms } from './alarms'
import { readIcon } from './icon'
import { commands, shortcutMatches } from './commands'
import { httpUrl } from '../browser-store'

export interface BrowserTab {
  id: number
  active: boolean
  url: string
  title: string
  muted: boolean
  audible: boolean
  status: 'loading' | 'complete'
  index: number
  documentId: string
}

export interface TabHost {
  tabs(): BrowserTab[]
  create(url: string, active: boolean): BrowserTab
  update(id: number, url?: string, active?: boolean, muted?: boolean): BrowserTab
  close(id: number): void
}

interface ActionState { icon?: string; title?: string; popup?: string; badge?: string; badgeColor?: string; disabled?: boolean }
interface MenuItem { id: string | number; title: string; contexts: string[]; enabled: boolean }

// Avoid compiling URL patterns supplied by extensions into backtracking regular expressions.
function wildcard(pattern: string, value: string) {
  const parts = pattern.split('*')
  const first = parts.shift()!
  if (!parts.length) return value === first
  const last = parts.pop()!
  if (!value.startsWith(first) || !value.endsWith(last)) return false
  let offset = first.length
  for (const part of parts) {
    const found = value.indexOf(part, offset)
    if (found < 0) return false
    offset = found + part.length
  }
  return offset <= value.length - last.length
}

function badgeColor(color: unknown) {
  if (typeof color === 'string' && /^(?:#[a-f0-9]{3,8}|[a-z]{1,24})$/i.test(color)) return color
  if (Array.isArray(color) && [3, 4].includes(color.length) && color.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
    return '#' + color.map(n => n.toString(16).padStart(2, '0')).join('')
  }
  throw new Error('无效的角标颜色')
}

function matches(pattern: string, address: string) {
  if (pattern === '<all_urls>') return true
  const match = /^(https?|\*):\/\/([^/]+)(\/.*)$/.exec(pattern)
  if (!match) return false
  const url = new URL(address)
  const [, scheme, host, path] = match
  if (scheme !== '*' && scheme + ':' !== url.protocol) return false
  if (host !== '*' && host !== url.hostname &&
    !(host.startsWith('*.') && (url.hostname === host.slice(2) || url.hostname.endsWith(host.slice(1))))) return false
  return wildcard(path, url.pathname + url.search)
}

export class ExtensionRuntime {
  private readonly preloads: string[]
  private readonly actions = new Map<string, Map<number, ActionState>>()
  private readonly grants = new Map<string, Map<number, string>>()
  private readonly items = new Map<string, Map<MenuItem['id'], MenuItem>>()
  private readonly alarms = new Map<string, ExtensionAlarms>()
  private readonly subscriptions = new Map<string, Set<string>>()
  private readonly workers = new WeakSet<Electron.ServiceWorkerMain>()
  private last: BrowserTab[] = []

  constructor(private win: BrowserWindow, private ses: Session, preload: string, private host: TabHost,
    private options: (id: string, page?: string) => Promise<void>, private changed: () => void) {
    this.preloads = (['frame', 'service-worker'] as const).map(type => ses.registerPreloadScript({ type, filePath: preload }))
    ipcMain.handle('extension:call', (event, method, args) => {
      if (event.sender.session !== ses || event.senderFrame !== event.sender.mainFrame) throw new Error('非法扩展请求')
      return this.invoke(event.senderFrame.url, method, args)
    })
    ses.serviceWorkers.on('running-status-changed', this.workerChanged)
  }

  private workerChanged = ({ runningStatus, versionId }: Electron.ServiceWorkersRunningStatusChangedEventParams) => {
    if (!['starting', 'running'].includes(runningStatus)) return
    const worker = this.ses.serviceWorkers.getWorkerFromVersionID(versionId)
    if (!worker || !worker.scope.startsWith('chrome-extension://') || this.workers.has(worker)) return
    this.workers.add(worker)
    worker.ipc.handle('extension:call', (event, method, args) => this.invoke(event.serviceWorker.scriptURL, method, args, true))
  }

  dispose() {
    for (const id of this.preloads) this.ses.unregisterPreloadScript(id)
    ipcMain.removeHandler('extension:call')
    this.ses.serviceWorkers.off('running-status-changed', this.workerChanged)
  }

  clear(id: string) {
    this.alarms.get(id)?.clearAll()
    this.alarms.delete(id)
    this.subscriptions.delete(id)
    this.actions.delete(id)
    this.items.delete(id)
    this.grants.delete(id)
  }

  getAction(id: string, tabId = this.host.tabs().find(t => t.active)?.id) {
    const state = this.actions.get(id)
    return { ...state?.get(-1), ...tabId && state?.get(tabId) }
  }

  shortcut(input: Electron.Input, execute: (id: string) => Promise<void>) {
    if (input.isAutoRepeat || !(input.control || input.meta || input.alt)) return false
    const tab = this.host.tabs().find(t => t.active)
    if (!tab) return false
    for (const ext of this.ses.extensions.getAllExtensions()) {
      const command = commands(ext).find(item => shortcutMatches(input, item.shortcut))
      if (!command) continue
      if (['_execute_action', '_execute_browser_action', '_execute_page_action'].includes(command.name)) {
        void execute(ext.id).catch(console.warn)
      } else {
        this.grant(ext, tab)
        void this.send(ext, 'commands.onCommand', [command.name, this.describe(ext, tab)], true).catch(console.warn)
      }
      return true
    }
    return false
  }

  private grant(ext: Extension, tab?: BrowserTab) {
    if (!tab || !ext.manifest.permissions?.includes('activeTab')) return
    const grants = this.grants.get(ext.id) ?? new Map<number, string>()
    grants.set(tab.id, tab.documentId)
    this.grants.set(ext.id, grants)
  }

  private describe(ext: Extension, tab: BrowserTab) {
    const permissions: string[] = ext.manifest.permissions ?? []
    const hosts: string[] = Array.isArray(ext.manifest.host_permissions) ? ext.manifest.host_permissions : permissions
    const read = permissions.includes('tabs') || this.grants.get(ext.id)?.get(tab.id) === tab.documentId ||
      hosts.some(pattern => matches(pattern, tab.url))
    return {
      id: tab.id, windowId: this.win.id, index: tab.index, active: tab.active, highlighted: tab.active,
      incognito: false, pinned: false, groupId: -1, status: tab.status,
      audible: tab.audible, mutedInfo: { muted: tab.muted },
      ...read && { url: tab.url, title: tab.title }
    }
  }

  private async send(ext: Extension, event: string, args: unknown[], wake = false) {
    const base = 'chrome-extension://' + ext.id + '/'
    for (const wc of webContents.getAllWebContents()) {
      if (!wc.isDestroyed() && wc.session === this.ses && wc.getURL().startsWith(base)) wc.send('extension:event', event, args)
    }
    if (!ext.manifest.background?.service_worker) return
    const workers = this.ses.serviceWorkers
    const running = Object.entries(workers.getAllRunning()).find(([, worker]) => worker.scope === base)
    const worker = running ? workers.getWorkerFromVersionID(+running[0]) :
      wake || this.subscriptions.get(ext.id)?.has(event) ? await workers.startWorkerForScope(base) : undefined
    if (worker && !worker.isDestroyed()) worker.send('extension:event', event, args)
  }

  click(ext: Extension) {
    const tab = this.host.tabs().find(t => t.active)
    this.grant(ext, tab)
    return this.send(ext, 'action.onClicked', [tab && this.describe(ext, tab)], true)
  }

  grantActive(id: string) {
    const ext = this.ses.extensions.getExtension(id)
    if (ext) this.grant(ext, this.host.tabs().find(t => t.active))
  }

  tabsChanged() {
    const previous = this.last
    const tabs = this.last = this.host.tabs()
    const active = tabs.find(tab => tab.active)
    const switched = previous.find(tab => tab.active)?.id !== active?.id
    for (const ext of this.ses.extensions.getAllExtensions()) {
      const notify = (event: string, ...args: unknown[]) => void this.send(ext, event, args).catch(console.warn)
      for (const tab of previous) {
        const now = tabs.find(t => t.id === tab.id)
        if (now?.documentId !== tab.documentId) {
          this.actions.get(ext.id)?.delete(tab.id)
          this.grants.get(ext.id)?.delete(tab.id)
          if (!now) notify('tabs.onRemoved', tab.id, { windowId: this.win.id, isWindowClosing: false })
        }
      }
      for (const tab of tabs) {
        const old = previous.find(t => t.id === tab.id)
        const info = this.describe(ext, tab)
        if (!old) notify('tabs.onCreated', info)
        else {
          const change = {
            ...old.muted !== tab.muted && { mutedInfo: info.mutedInfo },
            ...old.audible !== tab.audible && { audible: info.audible },
            ...old.status !== tab.status && { status: tab.status },
            ...info.url && old.url !== tab.url && { url: info.url },
            ...info.title && old.title !== tab.title && { title: info.title }
          }
          if (Object.keys(change).length) notify('tabs.onUpdated', tab.id, change, info)
        }
      }
      if (switched && active) notify('tabs.onActivated', { tabId: active.id, windowId: this.win.id })
    }
    if (switched || active?.documentId !== previous.find(t => t.active)?.documentId) {
      if (this.actions.size) this.changed()
    }
  }

  menus(params: Electron.ContextMenuParams): Electron.MenuItemConstructorOptions[] {
    const tab = this.host.tabs().find(t => t.active)
    if (!tab || params.formControlType === 'input-password' || params.frame?.parent) return []
    const contexts = ['all']
    if (params.selectionText) contexts.push('selection')
    if (params.isEditable) contexts.push('editable')
    if (httpUrl(params.linkURL)) contexts.push('link')
    if (['image', 'audio', 'video'].includes(params.mediaType)) contexts.push(params.mediaType)
    if (contexts.length === 1) contexts.push('page')
    const result: Electron.MenuItemConstructorOptions[] = []
    for (const [id, items] of this.items) {
      const ext = this.ses.extensions.getExtension(id)
      if (!ext) continue
      for (const item of items.values()) {
        if (!item.contexts.some(c => contexts.includes(c))) continue
        result.push({
          label: ext.name + ' · ' + item.title.replace('%s', () => params.selectionText.slice(0, 40)),
          enabled: item.enabled, click: () => {
            if (!this.host.tabs().some(t => t.active && t.documentId === tab.documentId)) return
            this.grant(ext, tab)
            void this.send(ext, 'contextMenus.onClicked', [{
              menuItemId: item.id, selectionText: params.selectionText, pageUrl: tab.url,
              editable: params.isEditable, linkUrl: httpUrl(params.linkURL), srcUrl: httpUrl(params.srcURL)
            }, this.describe(ext, tab)], true).catch(console.warn)
          }
        })
      }
    }
    return result
  }

  private async invoke(sender: string, method: string, args: any[], worker = false) {
    const url = URL.parse(sender)
    const ext = url?.protocol === 'chrome-extension:' && this.ses.extensions.getExtension(url.hostname)
    if (!ext || typeof method !== 'string' || !Array.isArray(args)) throw new Error('无效的扩展请求')
    const tabs = this.host.tabs()
    const [first, second] = args
    if (worker && method === 'subscribe' && /^tabs\.on(Created|Removed|Updated|Activated)$/.test(first)) {
      const events = this.subscriptions.get(ext.id) ?? new Set<string>()
      if (second) events.add(first)
      else events.delete(first)
      this.subscriptions.set(ext.id, events)
      return
    }
    if (method.startsWith('alarms.') && ext.manifest.permissions?.includes('alarms')) {
      const alarms = this.alarms.get(ext.id) ?? new ExtensionAlarms(alarm => {
        void this.send(ext, 'alarms.onAlarm', [alarm], true).catch(console.warn)
      })
      this.alarms.set(ext.id, alarms)
      return alarms.invoke(method, args)
    }
    const target = (id?: number) => {
      const tab = tabs.find(t => id === undefined ? t.active : id === t.id)
      if (!tab) throw new Error('标签不可用')
      return tab
    }
    const address = (value: string) => {
      const raw = httpUrl(value)
      if (!raw) throw new Error('只能打开 HTTP(S) 网页')
      return raw
    }
    switch (method) {
      case 'commands.getAll': return commands(ext)
      case 'runtime.openOptionsPage': return this.options(ext.id)
      case 'tabs.get': return this.describe(ext, target(first))
      case 'tabs.query': {
        const q = first ?? {}
        return tabs.map(t => this.describe(ext, t)).filter(t =>
          ['active', 'index', 'status', 'pinned', 'highlighted', 'groupId', 'audible'].every(k => q[k] === undefined || q[k] === t[k as keyof typeof t]) &&
          (q.muted === undefined || q.muted === t.mutedInfo.muted) &&
          (!q.title || (t.title && wildcard(q.title, t.title))) &&
          (q.windowId === undefined || q.windowId === -2 || q.windowId === t.windowId) &&
          (!q.url || (t.url && [q.url].flat().some(pattern => matches(pattern, t.url!)))))
      }
      case 'tabs.create': {
        const page = typeof first?.url === 'string' && URL.parse(first.url, ext.url)
        if (page && page.href.startsWith('chrome-extension://' + ext.id + '/')) return this.options(ext.id, page.href)
        return this.describe(ext, this.host.create(address(first?.url), first.active !== false))
      }
      case 'tabs.update': {
        const tab = target(typeof first === 'number' ? first : undefined)
        const change = second ?? first
        return this.describe(ext, this.host.update(tab.id, change.url === undefined ? undefined : address(change.url), change.active, change.muted))
      }
      case 'tabs.remove':
        for (const id of [first].flat()) this.host.close(target(id).id)
        return
      case 'windows.getCurrent':
      case 'windows.getLastFocused':
      case 'windows.getAll': {
        const window = { ...this.win.getBounds(), id: this.win.id, type: 'normal', focused: this.win.isFocused(),
          incognito: false, state: this.win.isMaximized() ? 'maximized' : 'normal',
          ...first?.populate && { tabs: tabs.map(tab => this.describe(ext, tab)) } }
        return method === 'windows.getAll' ? [window] : window
      }
    }
    if (method.startsWith('action.')) {
      const tabId = (typeof first === 'number' ? first : first?.tabId) ?? -1
      if (tabId !== -1) target(tabId)
      const actions = this.actions.get(ext.id) ?? new Map<number, ActionState>()
      this.actions.set(ext.id, actions)
      const state = actions.get(tabId) ?? {}
      actions.set(tabId, state)
      const current = this.getAction(ext.id, tabId)
      const defaults = ext.manifest.action ?? ext.manifest.browser_action ?? ext.manifest.page_action
      switch (method) {
        case 'action.setIcon': {
          const icon = await readIcon(ext.path, first.path)
          if (!icon) throw new Error('请使用扩展目录内的 PNG 图标')
          if (this.ses.extensions.getExtension(ext.id)?.path !== ext.path) return
          state.icon = icon
          break
        }
        case 'action.setTitle': state.title = String(first.title).slice(0, 256); break
        case 'action.getTitle': return current.title ?? defaults?.default_title ?? ext.name
        case 'action.setPopup': state.popup = String(first.popup).slice(0, 4096); break
        case 'action.getPopup': return current.popup ?? defaults?.default_popup ?? ''
        case 'action.setBadgeBackgroundColor': state.badgeColor = badgeColor(first.color); break
        case 'action.setBadgeText': state.badge = String(first.text ?? '').slice(0, 4); break
        case 'action.getBadgeText': return current.badge ?? ''
        case 'action.enable': state.disabled = false; break
        case 'action.disable': state.disabled = true; break
        case 'action.isEnabled': return !current.disabled
        default: throw new Error('不支持的操作')
      }
      this.changed()
      return
    }
    if (ext.manifest.permissions?.includes('contextMenus')) {
      const items = this.items.get(ext.id) ?? new Map<MenuItem['id'], MenuItem>()
      this.items.set(ext.id, items)
      switch (method) {
        case 'contextMenus.create':
        case 'contextMenus.update': {
          const raw = method.endsWith('create') ? first : { ...items.get(first), ...second, id: first }
          if (items.size >= 32 || !['string', 'number'].includes(typeof raw.id) || typeof raw.title !== 'string' ||
            (raw.contexts && !Array.isArray(raw.contexts))) throw new Error('无效的菜单项')
          items.set(raw.id, { id: raw.id, title: raw.title.slice(0, 100), enabled: raw.enabled !== false, contexts: raw.contexts ?? ['page'] })
          return
        }
        case 'contextMenus.remove': items.delete(first); return
        case 'contextMenus.removeAll': items.clear(); return
      }
    }
    throw new Error('扩展未授权或不支持此操作')
  }
}
