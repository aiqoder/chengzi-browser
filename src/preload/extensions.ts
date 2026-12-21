import { contextBridge, ipcRenderer } from 'electron'

// Runs in extension documents and MV3 workers. No shell bridge or arbitrary IPC.
function installChromeAPIs() {
  const world = globalThis as any
  const chrome = world.chrome
  if (!chrome?.runtime?.id || chrome.runtime.id !== world.location.hostname) return
  const bridge = world.chengziExtension
  type Listener = (...args: any[]) => void
  const events = new Map<string, Set<Listener>>()
  bridge.listen((name: string, args: unknown[]) => {
    for (const fn of events.get(name) ?? []) {
      try { fn(...args) } catch (error) { console.error(error) }
    }
  })
  function event(name: string) {
    const listeners = new Set<Listener>()
    events.set(name, listeners)
    const subscribe = (active: boolean) => {
      if (!world.document && name.startsWith('tabs.')) bridge.call('subscribe', [name, active]).catch(console.warn)
    }
    return {
      addListener: (fn: Listener) => {
        if (!listeners.size) subscribe(true)
        listeners.add(fn)
      },
      removeListener: (fn: Listener) => {
        if (listeners.delete(fn) && !listeners.size) subscribe(false)
      },
      hasListener: (fn: Listener) => listeners.has(fn),
      hasListeners: () => listeners.size > 0
    }
  }
  function call(method: string, args: any[]) {
    const cb = typeof args.at(-1) === 'function' ? args.pop() : undefined
    const result = bridge.call(method, args)
    if (!cb) return result
    result.then(cb, (error: unknown) => { console.warn(error); cb() })
  }
  function extend(name: string, methods: string[], names: string[]) {
    const api = chrome[name] ??= {}
    for (const method of methods) {
      api[method] = (...args: any[]) => call(name + '.' + method, args)
    }
    for (const key of names) api[key] = event(name + '.' + key)
    return api
  }
  extend('commands', ['getAll'], ['onCommand'])
  extend('runtime', ['openOptionsPage'], [])
  const action = extend('action', ['setIcon', 'setTitle', 'getTitle', 'setPopup', 'getPopup', 'getBadgeText',
    'setBadgeText', 'setBadgeBackgroundColor', 'enable', 'disable', 'isEnabled'], ['onClicked'])
  chrome.browserAction ??= action
  chrome.pageAction ??= action
  extend('tabs', ['query', 'get', 'update', 'create', 'remove'], ['onCreated', 'onRemoved', 'onActivated', 'onUpdated'])
  const windows = extend('windows', ['getCurrent', 'getLastFocused', 'getAll'], [])
  windows.WINDOW_ID_CURRENT ??= -2
  windows.WINDOW_ID_NONE ??= -1
  const permissions = chrome.runtime.getManifest().permissions ?? []
  if (permissions.includes('alarms') && !chrome.alarms?.create) {
    extend('alarms', ['get', 'getAll', 'create', 'clear', 'clearAll'], ['onAlarm'])
  }
  if (permissions.includes('contextMenus')) {
    const menus = extend('contextMenus', ['update', 'remove', 'removeAll'], ['onClicked'])
    let serial = 0
    menus.create = (input: any, callback?: Listener) => {
      const { onclick, ...data } = input
      const id = data.id ?? ++serial
      if (onclick) menus.onClicked.addListener((info: any, tab: any) => {
        if (info.menuItemId === id) onclick(info, tab)
      })
      const response = call('contextMenus.create', [{ ...data, id }, ...callback ? [callback] : []])
      response?.catch(console.warn)
      return id
    }
  }
}

const extension = process.type === 'service-worker'
  ? contextBridge.executeInMainWorld({ func: () => globalThis.location.protocol === 'chrome-extension:' })
  : location.protocol === 'chrome-extension:' && process.isMainFrame
if (extension) {
  contextBridge.exposeInMainWorld('chengziExtension', {
    call: (method: string, args: unknown[]) => ipcRenderer.invoke('extension:call', method, args),
    listen: (fn: (name: string, args: unknown[]) => void) => {
      ipcRenderer.on('extension:event', (_event, name, args) => fn(name, args))
    }
  })
  contextBridge.executeInMainWorld({ func: installChromeAPIs })
}
