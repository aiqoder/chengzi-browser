import { app, BrowserWindow, dialog, ipcMain, Menu, session, type WebContents } from 'electron'
import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Chat, ScheduledTask, Shortcut, Turn } from '../shared/types'
import { DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_OUTPUT } from '../shared/context-window'
import { applyEvent } from '../shared/turn'
import { Schedules } from './schedules'
import { Assistant } from './assistant'
import { Browser } from './browser'
import { Sessions } from './sessions'
import { thinkingLevels } from './agent'
import { contextWindowLimit, maxOutputLimit, supportsImages } from './model-catalog'
import { partitionName } from './browser-profiles'
import { createUpdater } from './updater'

const directory = resolve(process.env.CHENGZI_HOME || join(homedir(), '.chengzi-browser'))
mkdirSync(directory, { recursive: true, mode: 0o700 })
app.setName('橙子浏览器')
app.setPath('userData', directory)
app.setPath('sessionData', directory)
const mac = process.platform === 'darwin'

const shortcuts: Record<string, Shortcut> = {
  t: 'new', w: 'close', l: 'address', f: 'find', ',': 'settings', d: 'bookmark',
  r: 'reload', j: mac ? 'chat' : 'downloads', '[': 'back', ']': 'forward', '=': 'zoomIn', '+': 'zoomIn',
  'shift+j': mac ? 'downloads' : 'chat', 'shift+o': 'bookmarks', 'shift+b': 'bookmarkBar',
  [mac ? 'y' : 'h']: 'history',
  '-': 'zoomOut', '0': 'zoomReset', 'shift+t': 'restore', 'shift+h': 'history'
}

async function start() {
  await app.whenReady()
  const icon = join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'icon.png')
  if (mac && !app.isPackaged) app.dock?.setIcon(icon)
  Menu.setApplicationMenu(mac ? Menu.buildFromTemplate([
    { role: 'appMenu' }, { role: 'editMenu' },
    { label: '窗口', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'togglefullscreen' }] }
  ]) : null)
  const win = new BrowserWindow({
    icon,
    width: 1370, height: 890, minWidth: 900, minHeight: 620,
    titleBarStyle: mac ? 'hiddenInset' : 'default',
    trafficLightPosition: mac ? { x: 17, y: 15 } : undefined,
    backgroundColor: '#fafaf8', show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false
    }
  })
  const shell = win.webContents
  const bind = (wc: WebContents) => {
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.isComposing) return
      const key = input.key.toLowerCase()
      let action: Shortcut | undefined
      if (input.control && key === 'tab') action = input.shift ? 'previous' : 'next'
      else if (input.alt && input.meta && mac && input.code === 'KeyB') action = 'bookmarks'
      else if (input.alt && !input.meta && !input.control && input.code === 'KeyF') action = 'menu'
      else if (input.alt && key === 'arrowleft') action = 'back'
      else if (input.alt && key === 'arrowright') action = 'forward'
      else if (mac ? input.meta : input.control) {
        action = shortcuts[(input.shift && key !== '+' ? 'shift+' : '') + key]
      }
      if (!action) return
      event.preventDefault()
      shell.focus()
      shell.send('shortcut', action)
    })
  }
  bind(shell)
  shell.setWindowOpenHandler(() => ({ action: 'deny' }))
  shell.on('will-navigate', event => event.preventDefault())
  const browser = new Browser(win, directory, bind)
  const schedules = new Schedules(directory, (profile, completed) => {
    if (!shell.isDestroyed()) shell.send('schedulesChanged', { profile, completed })
  }, runScheduled)
  const assistant = new Assistant(directory, schedules)
  const sessions = new Sessions(directory)
  let resetting = false
  let closing = false
  const { providers, workspaces } = assistant
  const { background } = workspaces
  background.changed = sessionId => {
    if (!shell.isDestroyed() && !closing) shell.send('backgroundChanged', sessionId)
  }
  const profile = (id: string) => {
    const item = browser.state().profiles.find(p => p.id === id)
    if (!item) throw new Error('账号空间不存在')
    return item
  }
  async function runScheduled(task: ScheduledTask, runId: string): Promise<{ chatId: string; error?: string }> {
    const config = providers.settings()
    if (!config) throw new Error('请先配置模型服务')
    const { provider, endpoint, model, id } = config
    const turn: Turn = { id: runId, prompt: task.prompt, text: '', steps: [], started: Date.now(), skills: [] }
    const chat: Chat = {
      id: randomUUID(), profile: task.profile, service: JSON.stringify([provider, endpoint, model, id]),
      name: model, turns: [turn], updated: turn.started,
      schedule: { id: task.id, title: task.title },
      settings: { workspace: null, thinking: 'off', contextWindow: config.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
        maxOutput: config.maxOutput ?? DEFAULT_MAX_OUTPUT }
    }
    try {
      await assistant.ask({
        ...chat.settings, id: turn.id, sessionId: chat.id, profile: chat.profile, prompt: task.prompt,
        skills: [], service: chat.service, history: []
      }, browser, event => applyEvent(turn, event), task)
      if (closing || resetting || !schedules.list(task.profile).some(item => item.id === task.id)) throw new Error('任务已取消')
      profile(chat.profile)
      chat.updated = Date.now()
      sessions.save(chat)
    } catch (error) {
      // No saved conversation remains from which to manage these commands.
      await background.clear({ sessionId: chat.id })
      throw error
    }
    if (!shell.isDestroyed()) shell.send('scheduledChat', chat)
    return { chatId: chat.id, error: turn.error }
  }
  const trusted = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
    event.sender === shell && event.senderFrame === shell.mainFrame
  function handle(name: string, fn: (...args: any[]) => unknown) {
    ipcMain.handle(name, (event, ...args) => {
      if (!trusted(event)) throw new Error('不允许的请求')
      if (resetting) throw new Error('正在清除数据')
      if (closing && name === 'ask') throw new Error('应用正在退出')
      return fn(...args)
    })
  }
  const updater = createUpdater(win, directory)
  handle('updateStatus', updater.status)
  handle('checkUpdate', updater.check)
  handle('state', () => browser.state())
  handle('preview', id => browser.preview(id))
  handle('taskPreview', id => browser.taskPreview(id))
  handle('act', async action => {
    await browser.act(action)
    if (action.type === 'delete-profile') {
      assistant.stopProfile(action.id)
      schedules.removeProfile(action.id)
      for (const chat of sessions.list()) if (chat.profile === action.id) sessions.remove(chat.id)
      await background.clear({ profile: action.id })
    }
  })
  handle('schedules', id => schedules.list(profile(id).id))
  handle('changeSchedule', (id, change) => { schedules.change(profile(id).id, change) })
  handle('settings', () => providers.settings())
  handle('providers', () => providers.list())
  handle('activateProvider', (id, model) => providers.activate(id, model))
  handle('removeProvider', id => providers.remove(id))
  handle('probe', (config, key) => providers.probe(config, key))
  handle('levels', () => {
    const config = providers.settings()
    return config ? thinkingLevels(config) : []
  })
  handle('resetData', async () => {
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning', buttons: ['取消', '清除并退出'], defaultId: 0, cancelId: 0,
      message: '清除所有账号空间的浏览数据和应用设置？',
      detail: '将停止任务和下载，清除所有网站登录状态、已保存的登录账号、标签、历史、书签、对话、定时任务、笔记、模型密钥和设置。工作目录、技能文件和已下载的文件不受影响。此操作无法撤销。'
    })
    if (response !== 1 || closing || resetting) return
    resetting = true
    closing = true
    schedules.stop()
    assistant.stop()
    try {
      await Promise.all([background.clear(), browser.dispose()])
      for (const p of browser.state().profiles) {
        if (p.private) continue
        const ses = session.fromPartition(partitionName(p.id))
        await ses.closeAllConnections()
        await ses.clearAuthCache()
        await ses.clearData()
        await ses.clearCache()
        await ses.cookies.flushStore()
      }
      await shell.session.clearData()
      await shell.session.clearCache()
      // CHENGZI_HOME can point at an existing directory. Never recursively
      // clear it or delete user-managed downloads, skills or workspaces.
      for (const file of readdirSync(directory, { withFileTypes: true })) {
        if (!file.isFile()) continue
        if (/^login-accounts-p_[a-z0-9_]{1,64}\.json(?:\.tmp)?$/.test(file.name)) {
          rmSync(join(directory, file.name))
        }
        if (/^(?:tabs|profiles|schedules|providers|model|permissions|workspace-recent)\.json(?:\.[\da-f-]+)?(?:\.tmp)?$|^workspace-audit-\d{4}-\d\d-\d\d\.jsonl$/.test(file.name)) {
          rmSync(join(directory, file.name))
        }
      }
      sessions.clear()
    } catch {
      dialog.showErrorBox('数据未完全清除', '部分文件或网站数据清除失败。请重新启动，检查数据目录权限后再试。')
    } finally {
      flushed = true
      win.destroy()
    }
  })
  handle('skills', () => assistant.skills.list())
  handle('recent', () => ({ home: homedir(), paths: workspaces.recent() }))
  handle('workspace', (id, path) => workspaces.choose(win, path, !!profile(id).private))
  const owner = (id: string, sessionId: string) => ({ profile: profile(id).id, sessionId })
  handle('backgroundTasks', (id, sessionId) => background.list(owner(id, sessionId)))
  handle('backgroundOutput', (id, sessionId, task) => background.read(owner(id, sessionId), task))
  handle('stopBackground', async (id, sessionId, task) => { await background.stop(owner(id, sessionId), task) })
  handle('dismissBackground', (id, sessionId, task) => background.dismiss(owner(id, sessionId), task))
  handle('sessions', () => sessions.list())
  handle('saveSession', chat => {
    if (!profile(chat.profile).private) sessions.save(chat)
  })
  handle('deleteSession', async id => {
    sessions.remove(id)
    await background.clear({ sessionId: id })
  })
  handle('ollamaModels', async () => {
    const res = await fetch('http://127.0.0.1:11434/v1/models', {
      signal: AbortSignal.timeout(4000), redirect: 'error'
    })
    if (!res.ok) throw new Error('无法获取 Ollama 模型列表')
    const { data } = await res.json() as { data: { id: string }[] }
    return data.map(item => item.id).filter(id => typeof id === 'string' && id.length <= 160)
  })
  handle('save', (config, key) => providers.save(config, key))
  handle('capabilities', () => {
    const config = providers.settings()
    return {
      vision: !!config && supportsImages(config),
      maxOutput: config ? maxOutputLimit(config.model) : null,
      contextWindow: config ? contextWindowLimit(config.model) : null
    }
  })
  handle('catalog', (modelId: string) => {
    if (typeof modelId !== 'string' || !modelId.trim()) return null
    return {
      contextWindow: contextWindowLimit(modelId),
      maxOutput: maxOutputLimit(modelId)
    }
  })
  handle('ask', request => assistant.ask(request, browser, event => {
    if (!shell.isDestroyed()) shell.send('chat', event)
  }))
  ipcMain.on('stop', (event, id) => { if (trusted(event)) assistant.stop(id) })
  ipcMain.on('bounds', (event, rect) => { if (trusted(event)) browser.bounds(rect) })
  shell.on('did-start-navigation', event => {
    if (event.isMainFrame) {
      assistant.stop()
      // Private conversations cannot be restored after a renderer reload.
      for (const space of browser.state().profiles) {
        if (space.private) void background.clear({ profile: space.id }).catch(() => console.warn('隐私任务未完全清理'))
      }
      browser.bounds(null)
    }
  })
  win.once('ready-to-show', () => win.show())
  let flushed = false
  win.on('close', event => {
    if (flushed) return
    event.preventDefault()
    if (closing) return
    closing = true
    schedules.stop()
    assistant.stop()
    void Promise.allSettled([background.clear(), browser.dispose()]).then(results => {
      if (results.some(result => result.status === 'rejected')) console.warn('退出时部分资源未清理')
      flushed = true
      if (!win.isDestroyed()) win.close()
    })
  })
  app.on('second-instance', () => {
    if (win.isMinimized()) win.restore()
    win.focus()
  })
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) await win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else await win.loadFile(join(__dirname, '../renderer/index.html'))
  if (!closing) schedules.start(() => assistant.available)
}

app.on('window-all-closed', () => app.quit())
if (!app.requestSingleInstanceLock()) app.quit()
else start().catch(error => {
  console.error(error)
  app.exit(1)
})
