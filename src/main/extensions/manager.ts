import { existsSync, readFileSync, rmSync } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BrowserWindow, dialog, type WebContents } from 'electron'
import { matchesPlugin, type ExtensionChange } from '../../shared/extensions'
import { atomicWrite } from '../browser-store'
import { type InstalledPlugin, archiveLimit, contentCode, pack, parsePlugin, pluginValues, revisePlugin, unpack } from './package'
import { invokeNode } from './node'

export class ExtensionManager {
  private readonly file: string
  private items: InstalledPlugin[] = []
  private windows = new Map<string, BrowserWindow>()
  private closed = false

  constructor(private win: BrowserWindow, directory: string, private preload: string,
    private active: () => WebContents | undefined) {
    this.file = join(directory, 'plugins.json')
    if (!existsSync(this.file)) return
    try {
      for (const record of JSON.parse(readFileSync(this.file, 'utf8'))) {
        const item = parsePlugin(record.files)
        if (this.items.some(p => p.id === item.id)) continue
        try { item.values = pluginValues(item.settings, record.values) }
        catch { console.warn('插件配置无效，已恢复默认值', item.id) }
        this.items.push({ ...item, enabled: record.enabled === true, pinned: record.pinned === true })
      }
    } catch (error) {
      console.error('读取插件失败', error)
      this.closed = true
    }
  }

  private summaries() {
    return this.items.map(({ files, ...item }) => item)
  }

  private publish() {
    if (!this.closed && !this.win.isDestroyed()) this.win.webContents.send('extensionsChanged', this.summaries())
  }

  private save(items: InstalledPlugin[]) {
    if (this.closed) throw new Error('插件库不可用')
    atomicWrite(this.file, items.map(({ files, enabled, pinned, values }) => ({ files, enabled, pinned, values })))
    this.items = items
    this.publish()
  }

  private add(item: InstalledPlugin) {
    if (this.items.some(p => p.id === item.id)) throw new Error('插件 ID 已存在，请先移除旧版或更换 ID')
    this.save([...this.items, item])
  }

  private saveFromAgent(item: InstalledPlugin, previous?: InstalledPlugin) {
    item.enabled = true
    if (previous) {
      this.save(this.items.map(p => p === previous ? item : p))
      this.windows.get(previous.id)?.destroy()
    } else {
      this.add(item)
    }
    return { id: item.id, name: item.name, version: item.version, enabled: item.enabled, saved: true }
  }

  createFromAgent(source: string) {
    return this.saveFromAgent(parsePlugin(JSON.parse(source)))
  }

  edit(id: string) {
    if (this.closed) throw new Error('插件库不可用')
    const original = this.items.find(p => p.id === id)
    if (!original) throw new Error('找不到插件')
    const source = JSON.stringify(original.files)
    return {
      read(offset: number) {
        if (!Number.isSafeInteger(offset) || offset < 0 || offset >= source.length) throw new Error('插件读取位置无效')
        const end = Math.min(offset + 18000, source.length)
        return source.slice(offset, end) + (end < source.length ? '\n下一段偏移量：' + end : '')
      },
      update: (patch: string) => {
        // Pin and settings changes retain the file object. Replacements invalidate this edit.
        const current = this.items.find(p => p.files === original.files)
        if (!current) throw new Error('插件已被修改或移除，请重新读取')
        return this.saveFromAgent(revisePlugin(current, patch), current)
      }
    }
  }

  async change(change?: ExtensionChange) {
    await this.applyChange(change)
    return this.summaries()
  }

  private async applyChange(change?: ExtensionChange) {
    if (this.closed) throw new Error('插件库不可用，请检查 plugins.json')
    if (!change) return
    const filters = [{ name: '橙子插件', extensions: ['zip'] }]
    if (change.type === 'import') {
      const { filePaths } = await dialog.showOpenDialog(this.win, { properties: ['openFile'], filters })
      const file = filePaths[0]
      if (file) {
        const info = await stat(file)
        if (!info.isFile() || info.size > archiveLimit) throw new Error('请选择不超过 2 MB 的 ZIP 文件')
        this.add(await unpack(await readFile(file)))
      }
      return
    }
    const item = this.items.find(p => p.id === change.id)
    if (!item) throw new Error('找不到插件')
    if (change.type === 'configure') {
      if (!item.settings || !change.values) throw new Error('缺少插件配置')
      const values = pluginValues(item.settings, change.values)
      this.save(this.items.map(p => p === item ? { ...p, values } : p))
    }
    if (change.type === 'run') await this.open(item)
    if (change.type === 'export') {
      const { filePath } = await dialog.showSaveDialog(this.win, { defaultPath: item.id + '.zip', filters })
      if (filePath) await writeFile(filePath, pack(item.files))
    }
    if (change.type === 'pin') {
      this.save(this.items.map(p => p === item ? { ...p, pinned: !p.pinned } : p))
    }
    if (change.type === 'toggle' || change.type === 'remove') {
      const remove = change.type === 'remove'
      if (remove || !item.enabled) {
        const { response } = await dialog.showMessageBox(this.win, {
          type: 'warning', buttons: ['取消', remove ? '移除' : '信任并启用'], cancelId: 0, defaultId: 0,
          message: (remove ? '移除插件 ' : '启用插件 ') + item.name + '？',
          detail: remove ? '插件及其设置将从本机删除。' :
            '可读取和修改以下网站的数据：\n' + item.matches.join('\n') +
            (item.files['node.cjs'] ? '\n此插件还能通过 Node.js 读写本机文件、联网和执行系统命令。' : '') +
            '\n请先核对权限，仅启用可信插件。'
        })
        if (response !== 1 || !this.items.includes(item)) return
      }
      this.save(remove ? this.items.filter(p => p !== item) :
        this.items.map(p => p === item ? { ...p, enabled: !p.enabled, error: undefined } : p))
      this.windows.get(item.id)?.destroy()
    }
  }

  attach(wc: WebContents, available: () => boolean) {
    let previous = ''
    let ready = false
    const run = () => {
      if (!ready || this.closed || !available()) return
      const url = wc.getURL()
      if (previous === url) return
      previous = url
      for (const item of this.items) {
        const code = item.files['content.js']
        if (!code || !item.enabled || !matchesPlugin(item, url)) continue
        void wc.mainFrame.executeJavaScript(contentCode(code, item.values)).catch(error => {
          if (!available() || previous !== url) return
          item.error = String(error).slice(0, 300)
          this.publish()
        })
      }
    }
    wc.on('did-navigate', () => { ready = false; previous = '' })
    wc.on('dom-ready', () => { ready = true; run() })
    wc.on('did-navigate-in-page', (_, _url, main) => { if (main) run() })
  }

  private async open(item: InstalledPlugin) {
    const page = this.active()
    const html = item.files['index.html']
    if (!html || !item.enabled || !page || !matchesPlugin(item, page.getURL())) throw new Error('请在匹配的网页使用此插件')
    const address = page.getURL()
    this.windows.get(item.id)?.destroy()
    const popup = new BrowserWindow({
      parent: this.win, title: item.name, width: 460, height: 560, autoHideMenuBar: true,
      webPreferences: { preload: this.preload, partition: 'plugin-' + item.id, sandbox: true,
        contextIsolation: true, nodeIntegration: false, webviewTag: false }
    })
    this.windows.set(item.id, popup)
    const wc = popup.webContents
    const controller = new AbortController()
    const close = () => { if (!popup.isDestroyed()) popup.destroy() }
    page.once('destroyed', close)
    page.on('did-start-navigation', navigating)
    function navigating(details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) {
      if (details.isMainFrame) close()
    }
    popup.once('closed', () => {
      controller.abort()
      page.removeListener('destroyed', close)
      page.removeListener('did-start-navigation', navigating)
      if (this.windows.get(item.id) === popup) this.windows.delete(item.id)
    })
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', event => event.preventDefault())
    wc.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    wc.session.setPermissionCheckHandler(() => false)
    const csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"
    const source = 'data:text/html;charset=utf-8;base64,' + Buffer.from(
      '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + csp + '">' + html
    ).toString('base64')
    const check = (event: Electron.IpcMainInvokeEvent) => {
      if (controller.signal.aborted || event.senderFrame !== wc.mainFrame || wc.getURL() !== source ||
          this.active() !== page || page.getURL() !== address || !this.items.some(p => p.id === item.id && p.enabled)) {
        throw new Error('请在原网页重新打开插件')
      }
    }
    wc.ipc.handle('plugin:settings', event => {
      check(event)
      return this.items.find(p => p.id === item.id)!.values
    })
    wc.ipc.handle('plugin:page', (event, code) => {
      check(event)
      if (typeof code !== 'string' || !code.trim()) throw new Error('需要网页脚本')
      return page.mainFrame.executeJavaScript(code)
    })
    wc.ipc.handle('plugin:node', (event, data) => {
      check(event)
      const code = item.files['node.cjs']
      if (!code) throw new Error('插件未包含 node.cjs')
      return invokeNode(code, data, controller.signal)
    })
    try { await popup.loadURL(source) }
    catch (error) { close(); throw error }
  }

  dispose(reset: boolean) {
    this.closed = true
    for (const popup of this.windows.values()) popup.destroy()
    if (reset) rmSync(this.file, { force: true })
  }
}
