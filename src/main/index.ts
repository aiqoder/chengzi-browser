import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, protocol, session, WebContentsView, type WebContents } from 'electron'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Chat, Rect, ScheduledTask, Shortcut, Turn } from '../shared/types'
import { sessionOptions } from '../shared/context-window'
import { applyEvent } from '../shared/turn'
import { Schedules } from './schedules'
import { Assistant } from './assistant'
import { Browser } from './browser'
import { Sessions } from './sessions'
import { providerPresets } from './model-catalog'
import { webPartition } from './browser-store'
import { createUpdater } from './updater'

protocol.registerSchemesAsPrivileged([{ scheme: 'chengzi', privileges: { standard: true, stream: true } }])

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
  if (mac && !app.isPackaged) app.dock?.setIcon(join(app.getAppPath(), 'resources/icon-mac.png'))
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
      if (key === 'f12' && !input.control && !input.meta && !input.alt && !input.shift) {
        event.preventDefault()
        if (!input.isAutoRepeat) browser.inspect()
        return
      }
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
  // 只允许外壳创建一个同源空白文档，Vue 将现有聊天组件挂到这个原生视图。
  let panelView: WebContentsView | undefined
  function disposePanel() {
    const view = panelView
    panelView = undefined
    if (!view) return
    if (!win.isDestroyed()) win.contentView.removeChildView(view)
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false })
  }
  win.once('closed', disposePanel)
  shell.setWindowOpenHandler(({ url, frameName }) => {
    if (panelView || url !== 'about:blank' || frameName !== 'chengzi-assistant') return { action: 'deny' }
    return {
      action: 'allow',
      createWindow(options: Electron.WebContentsViewConstructorOptions) {
        const view = new WebContentsView({ webContents: options.webContents })
        const child = view.webContents
        child.setWindowOpenHandler(() => ({ action: 'deny' }))
        child.on('will-navigate', event => event.preventDefault())
        bind(child)
        view.setVisible(false)
        view.setBackgroundColor('#00000000')
        view.setBorderRadius(12)
        win.contentView.addChildView(view)
        panelView = view
        return child
      }
    }
  })
  shell.on('will-navigate', event => event.preventDefault())
  shell.on('context-menu', (_event, { formControlType, isEditable, editFlags }) => {
    // 地址栏等普通文本框属于主窗口，网页视图有独立的右键菜单。
    if (formControlType !== 'input-text') return
    Menu.buildFromTemplate([
      { label: '剪切', role: 'cut', enabled: isEditable && editFlags.canCut },
      { label: '复制', role: 'copy', enabled: editFlags.canCopy },
      { label: '粘贴', role: 'paste', enabled: isEditable && editFlags.canPaste },
      { label: '删除', role: 'delete', enabled: isEditable && editFlags.canDelete }
    ]).popup({ window: win })
  })
  const schedules = new Schedules(directory, completed => {
    if (!shell.isDestroyed()) shell.send('schedulesChanged', { completed })
  }, runScheduled, task => {
    const removed: string[] = []
    try {
      sessions.removeScheduled(task, id => removed.push(id))
    } finally {
      if (removed.length && !shell.isDestroyed()) shell.send('schedulesChanged', { removed })
      for (const sessionId of removed) {
        void background.clear({ sessionId }).catch(() => console.warn('无法结束已删除对话的后台任务'))
      }
    }
  })
  const assistant = new Assistant(directory, schedules)
  const browser = new Browser(win, directory, bind, join(__dirname, '../preload/extensions.cjs'), assistant.providers)
  const sessions = new Sessions(directory)
  let resetting = false
  let closing = false
  const { providers, workspaces } = assistant
  const { background } = workspaces
  background.changed = sessionId => {
    if (!shell.isDestroyed() && !closing) shell.send('backgroundChanged', sessionId)
  }
  async function runScheduled(task: ScheduledTask, runId: string): Promise<{ chatId: string; error?: string }> {
    const config = providers.settings()
    if (!config) throw new Error('请先配置模型服务')
    const { provider, endpoint, model, id } = config
    const turn: Turn = { id: runId, prompt: task.prompt, text: '', steps: [], started: Date.now(), skills: [] }
    const chat: Chat = {
      id: randomUUID(), service: JSON.stringify([provider, endpoint, model, id]),
      name: model, turns: [turn], updated: turn.started,
      schedule: { id: task.id, title: task.title },
      settings: sessionOptions(config.capabilities)
    }
    try {
      await assistant.ask({
        ...chat.settings, id: turn.id, sessionId: chat.id, prompt: task.prompt,
        skills: [], service: chat.service, history: []
      }, browser, event => applyEvent(turn, event), task)
      if (closing || resetting || !schedules.list().some(item => item.id === task.id)) throw new Error('任务已取消')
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
  handle('extensions', change => browser.extensions!.change(change))
  handle('state', () => browser.state())
  handle('preview', id => browser.preview(id))
  handle('pickBlock', (id, existing) => browser.pickBlock(id, existing))
  handle('taskPreview', id => browser.taskPreview(id))
  handle('act', action => browser.act(action))
  handle('schedules', () => schedules.list())
  handle('changeSchedule', change => { schedules.change(change) })
  handle('settings', () => providers.settings())
  handle('logins', change => browser.logins(change))
  handle('providers', () => providers.list())
  handle('activateProvider', (id, model) => providers.activate(id, model))
  handle('removeProvider', id => providers.remove(id))
  handle('probe', (config, key) => providers.probe(config, key))
  handle('providerPresets', providerPresets)
  handle('resetData', async () => {
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning', buttons: ['取消', '清除并退出'], defaultId: 0, cancelId: 0,
      message: '清除全部浏览数据和应用设置？',
      detail: '将停止任务和下载，清除所有网站登录状态、已保存的账号和密码、已安装的插件、标签、历史、书签、对话、定时任务、笔记、模型与翻译密钥和设置。工作目录、技能文件和已下载的文件不受影响。此操作无法撤销。'
    })
    if (response !== 1 || closing || resetting) return
    resetting = true
    closing = true
    schedules.stop()
    assistant.stop()
    try {
      await Promise.all([background.clear(), browser.dispose(true)])
      // 全量重置也清除旧版遗留的持久分区。
      const partitions = new Set([webPartition])
      if (existsSync(join(directory, 'Partitions'))) {
        for (const name of readdirSync(join(directory, 'Partitions'))) {
          if (/^czprofile-p_[a-z0-9_]{1,64}$/.test(name)) partitions.add('persist:' + name)
        }
      }
      for (const partition of partitions) {
        const ses = session.fromPartition(partition)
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
        if (/^(?:tabs|profiles|schedules|providers|translation|model|permissions|privacy|workspace-recent|deletion)\.json(?:\.[\da-f-]+)?(?:\.tmp)?$|^workspace-audit-\d{4}-\d\d-\d\d\.jsonl$/.test(file.name)) {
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
  handle('useTrash', (enabled?: boolean) => enabled === undefined ? workspaces.useTrash : workspaces.setUseTrash(enabled))
  handle('recent', async () => ({ home: homedir(), ...await workspaces.recent() }))
  handle('revealFile', (path, workspace) => workspaces.revealFile(path, workspace, assistant.policy))
  handle('workspace', path => workspaces.choose(win, path))
  handle('openFolder', (path: string | null | undefined, sessionId?: string) => workspaces.openFolder(path, sessionId))
  handle('backgroundTasks', sessionId => background.list({ sessionId }))
  handle('backgroundOutput', (sessionId, task) => background.read({ sessionId }, task))
  handle('stopBackground', async (sessionId, task) => { await background.stop({ sessionId }, task) })
  handle('dismissBackground', (sessionId, task) => background.dismiss({ sessionId }, task))
  handle('sessions', () => sessions.list())
  handle('saveSession', chat => {
    sessions.save(chat)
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
  handle('ask', request => assistant.ask(request, browser, event => {
    if (!shell.isDestroyed()) shell.send('chat', event)
  }))
  handle('steer', (id, messageId, prompt) => assistant.steer(id, messageId, prompt))
  ipcMain.on('stop', (event, id) => { if (trusted(event)) assistant.stop(id) })
  ipcMain.on('bounds', (event, rect) => { if (trusted(event)) browser.bounds(rect) })
  ipcMain.on('panelBounds', (event, rect: Rect | null) => {
    if (!trusted(event) || !panelView || win.isDestroyed()) return
    if (!rect) {
      panelView.setVisible(false)
      return
    }
    if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return
    const [w, h] = win.getContentSize()
    const width = Math.min(w, Math.max(1, Math.round(rect.width)))
    const height = Math.min(h, Math.max(1, Math.round(rect.height)))
    const x = Math.max(0, Math.min(w - width, Math.round(rect.x)))
    const y = Math.max(0, Math.min(h - height, Math.round(rect.y)))
    panelView.setBounds({ x, y, width, height })
    if (!panelView.getVisible()) panelView.setVisible(true)
  })
  ipcMain.on('themeSource', (event, source: unknown) => {
    if (trusted(event) && (source === 'system' || source === 'dark' || source === 'light')) {
      nativeTheme.themeSource = source
    }
  })
  shell.on('did-start-navigation', event => {
    if (event.isMainFrame) {
      disposePanel()
      assistant.stop()
      browser.bounds(null)
    }
  })
  win.once('ready-to-show', () => { win.maximize(); win.show() })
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
