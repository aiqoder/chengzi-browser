import { BrowserWindow, dialog, type Session } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { atomicWrite, httpUrl } from '../browser-store'
import type { ExtensionChange, ExtensionItem } from '../../shared/extensions'
import type { StoreState } from '../../shared/webstore'
import { extensionId } from './crx'
import { readIcon } from './icon'
import { preparePackage, webStoreId } from './package'
import { ExtensionRuntime, type TabHost } from './runtime'

const registration = z.object({
  id: z.string().regex(/^[a-p]{32}$/), directory: z.uuid(), source: z.enum(['folder', 'zip', 'crx', 'store']),
  path: z.string(), name: z.string(), version: z.string(), enabled: z.boolean(), pinned: z.boolean()
})
type Registration = z.infer<typeof registration>
type Manifest = Electron.Extension['manifest']
const errorText = (e: unknown) => e instanceof Error ? e.message : String(e)
const strings = (values: unknown): string[] => Array.isArray(values) ? values.filter(v => typeof v === 'string') : []
const actionOf = (m: Manifest) => m.action ?? m.browser_action ?? m.page_action
const optionsOf = (m: Manifest) => m.options_ui?.page ?? m.options_page

function describe(m: Manifest) {
  const scripts = Array.isArray(m.content_scripts) ? m.content_scripts : []
  const permissions = [...new Set<string>([
    ...strings(m.permissions), ...strings(m.host_permissions),
    ...scripts.flatMap((script: { matches?: unknown }) => strings(script?.matches))
  ])]
  const warnings = []
  if (m.manifest_version === 2) warnings.push('旧版 Manifest V2 可能无法运行')
  for (const api of ['nativeMessaging', 'declarativeNetRequest', 'declarativeNetRequestWithHostAccess',
    'identity', 'sidePanel', 'proxy', 'webRequestBlocking', 'offscreen', 'tabCapture', 'bookmarks', 'history']) {
    if (permissions.includes(api)) warnings.push(api + ' 可能不可用')
  }
  if (m.chrome_url_overrides) warnings.push('内置页面替换不可用')
  return { permissions, warnings }
}

async function displayName(root: string, manifest: Manifest) {
  const key = /^__MSG_([\w@]+)__$/.exec(manifest.name)?.[1]
  let name: string = manifest.name
  if (key && /^[a-zA-Z_0-9-]+$/.test(manifest.default_locale)) {
    try {
      const file = join(root, '_locales', manifest.default_locale, 'messages.json')
      const messages = (await stat(file)).size <= 2_000_000 && JSON.parse(await readFile(file, 'utf8'))
      if (typeof messages[key]?.message === 'string') name = messages[key].message
    } catch { /* Use the raw manifest name until Chromium resolves the locale. */ }
  }
  return name.replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, 100)
}

export class ExtensionManager {
  private readonly file: string
  private readonly root: string
  private readonly runtime: ExtensionRuntime
  private readonly abort = new AbortController()
  private readonly errors = new Map<string, string>()
  private readonly manifests = new Map<string, Manifest>()
  private readonly icons = new Map<string, string>()
  private readonly windows = new Map<BrowserWindow, string>()
  private records: Registration[] = []
  private busy?: Promise<void>
  private loadError?: string

  constructor(private win: BrowserWindow, private ses: Session, directory: string, preload: string, private host: TabHost,
    private storeChanged: () => void) {
    this.file = join(directory, 'extensions.json')
    this.root = join(directory, 'extension-packages')
    this.runtime = new ExtensionRuntime(win, ses, preload, host, (id, page) => this.open(id, true, page), () => this.publish())
  }

  async restore() {
    try {
      this.records = registration.array().parse(JSON.parse(await readFile(this.file, 'utf8')))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.loadError = '扩展记录损坏，已暂停加载以保护原数据'
      return
    }
    for (const record of this.records) {
      try {
        const root = join(this.root, record.directory)
        const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'))
        if (typeof manifest?.key !== 'string' || extensionId(Buffer.from(manifest.key, 'base64')) !== record.id) {
          throw new Error('安装副本无效，请移除并重新安装')
        }
        this.manifests.set(record.id, manifest)
        if (record.enabled) await this.load(record)
        await this.icon(record)
      } catch (error) { this.errors.set(record.id, errorText(error)) }
    }
  }

  private async icon(record: Registration) {
    const m = this.manifests.get(record.id)
    const icon = await readIcon(join(this.root, record.directory), actionOf(m)?.default_icon ?? m.icons).catch(() => undefined)
    if (icon) this.icons.set(record.id, icon)
    else this.icons.delete(record.id)
  }

  list(): ExtensionItem[] {
    if (this.loadError) throw new Error(this.loadError)
    return this.records.map(record => {
      const { id, name, version, source, pinned } = record
      const m = this.manifests.get(id) ?? {}
      const action = this.runtime.getAction(id)
      return {
        id, name, version, source, pinned, enabled: !!this.ses.extensions.getExtension(id),
        options: !!optionsOf(m), action: !!actionOf(m), icon: action.icon ?? this.icons.get(id),
        description: typeof m.description === 'string' ? m.description : '',
        manifestVersion: m.manifest_version, ...describe(m), error: this.errors.get(id),
        title: action.title || actionOf(m)?.default_title || name, badge: action.badge, badgeColor: action.badgeColor, disabled: action.disabled
      }
    })
  }

  storeState(id?: string): StoreState {
    return { id, installed: this.records.some(record => record.id === id), busy: !!this.busy }
  }

  private publish() {
    if (!this.abort.signal.aborted && !this.win.isDestroyed() && !this.loadError) {
      this.win.webContents.send('extensionsChanged', this.list())
    }
  }

  shortcut(input: Electron.Input) {
    return !this.busy && !this.abort.signal.aborted && this.runtime.shortcut(input, id => this.open(id, false))
  }

  tabsChanged() { if (this.records.length) this.runtime.tabsChanged() }
  menus(params: Electron.ContextMenuParams) { return this.runtime.menus(params) }

  private async load(record: Registration) {
    const ext = await this.ses.extensions.loadExtension(join(this.root, record.directory), { allowFileAccess: false })
    if (ext.id !== record.id || this.abort.signal.aborted) {
      this.ses.extensions.removeExtension(ext.id)
      throw new Error('扩展标识不匹配或浏览器正在关闭')
    }
    record.name = ext.name
    this.manifests.set(ext.id, ext.manifest)
    this.errors.delete(ext.id)
  }

  private unload(id: string) {
    for (const [window, owner] of this.windows) if (owner === id && !window.isDestroyed()) window.destroy()
    if (this.ses.extensions.getExtension(id)) this.ses.extensions.removeExtension(id)
    this.runtime.clear(id)
  }

  private async replace(next: Registration | undefined, previous?: Registration) {
    const records = previous ? this.records.flatMap(r => r === previous ? next ?? [] : r) : [...this.records, next!]
    const id = (previous ?? next)!.id
    const old = this.manifests.get(id)
    const wasLoaded = !!this.ses.extensions.getExtension(id)
    if (previous) this.unload(id)
    try {
      if (next?.enabled) await this.load(next)
      atomicWrite(this.file, records)
      this.records = records
      this.errors.delete(id)
    } catch (error) {
      this.unload(id)
      this.manifests.set(id, old)
      if (previous && wasLoaded) {
        await this.load(previous).catch(e => this.errors.set(id, errorText(e)))
      } else if (previous) this.errors.set(id, errorText(error))
      throw error
    }
    if (!next) {
      this.manifests.delete(id)
      this.icons.delete(id)
    }
    if (previous && previous.directory !== next?.directory) await this.erase(previous)
  }

  private async erase(record: Registration) {
    await rm(join(this.root, record.directory), { force: true, recursive: true })
      .catch(error => console.warn('无法删除扩展副本', error))
  }

  private async install(source: Registration['source'], path: string, previous?: Registration) {
    if (!previous && this.records.some(r => r.source === source && r.path === path)) {
      throw new Error('此扩展已安装，请在扩展管理中更新')
    }
    const directory = randomUUID()
    const root = join(this.root, directory)
    await mkdir(root, { recursive: true, mode: 0o700 })
    try {
      const { id, manifest: m } = await preparePackage(root, source, path, this.abort.signal,
        previous && this.manifests.get(previous.id)?.key)
      if (previous && previous.id !== id) throw new Error('更新包的扩展 ID 不匹配')
      if (!previous && this.records.some(r => r.id === id)) {
        throw new Error('此扩展已安装，请在扩展管理中更新')
      }
      if (previous && source === 'store' && m.version.localeCompare(previous.version, 'en', { numeric: true }) <= 0) {
        throw new Error('商店没有更高版本')
      }
      const { permissions, warnings } = describe(m)
      const name = await displayName(root, m)
      const { response } = await dialog.showMessageBox(this.win, {
        type: 'warning', buttons: ['取消', previous ? '更新扩展' : '添加扩展'], defaultId: 0, cancelId: 0,
        message: (previous ? '更新' : '添加') + '扩展「' + name + '」？',
        detail: [
          source === 'store' ? 'Chrome 应用商店 · ' + id : path,
          '版本 ' + m.version + ' · Manifest V' + m.manifest_version,
          '扩展可能读取或更改网页数据、打开或关闭标签。请仅安装可信来源。' +
            (['folder', 'zip'].includes(source) ? '此来源未经签名验证。' : ''),
          '声明的权限和网站范围\n' + (permissions.join('、') || '无'),
          ...warnings
        ].join('\n\n')
      })
      if (response !== 1) return
      this.abort.signal.throwIfAborted()
      const record = { id, source, path, directory, version: m.version, name,
        enabled: previous?.enabled ?? true, pinned: previous?.pinned ?? false }
      await this.replace(record, previous)
      if (!record.enabled) this.manifests.set(id, m)
      await this.icon(record)
    } finally {
      if (!this.records.some(r => r.directory === directory)) await rm(root, { recursive: true, force: true })
    }
  }

  private async open(id: string, options: boolean, page?: string) {
    const ext = this.ses.extensions.getExtension(id)
    if (!ext || this.abort.signal.aborted) throw new Error('请先启用扩展')
    if (this.windows.size >= 12) throw new Error('请先关闭部分扩展窗口')
    if (!options) {
      if (this.runtime.getAction(id).disabled) throw new Error('当前页面无法使用该扩展')
      this.runtime.grantActive(id)
    }
    const target = page ?? (options ? optionsOf(ext.manifest) : this.runtime.getAction(id).popup ?? actionOf(ext.manifest)?.default_popup)
    if (!target && !options) return this.runtime.click(ext)
    const url = typeof target === 'string' && URL.parse(target, ext.url)
    const own = (raw: string) => raw.startsWith('chrome-extension://' + id + '/')
    if (!url || !own(url.href)) throw new Error('无效的扩展页面')
    const bounds = this.win.getContentBounds()
    const width = options ? 880 : 420
    const popup = new BrowserWindow({
      parent: this.win, show: false, title: ext.name, width, height: options ? 680 : 560,
      ...!options && { x: bounds.x + bounds.width - width - 14, y: bounds.y + 84 },
      webPreferences: { session: this.ses, sandbox: true, contextIsolation: true, nodeIntegration: false }
    })
    this.windows.set(popup, id)
    popup.once('closed', () => this.windows.delete(popup))
    const wc = popup.webContents
    const external = (raw: string) => {
      const url = httpUrl(raw)
      if (url) { try { this.host.create(url, true) } catch (error) { console.warn(error) } }
    }
    wc.setWindowOpenHandler(({ url }) => {
      if (own(url)) void this.open(id, true, url).catch(console.warn)
      else external(url)
      return { action: 'deny' }
    })
    wc.on('will-navigate', event => {
      if (!own(event.url)) { event.preventDefault(); external(event.url) }
    })
    wc.on('will-redirect', event => { if (!own(event.url)) event.preventDefault() })
    try {
      await popup.loadURL(url.href)
      if (popup.isDestroyed()) return
      if (!options) popup.once('blur', () => popup.close())
      popup.show()
    } catch (error) {
      if (!popup.isDestroyed()) popup.destroy()
      throw error
    }
  }

  async change(change?: ExtensionChange) {
    if (!change) return this.list()
    if (this.loadError) throw new Error(this.loadError)
    if (this.busy || this.abort.signal.aborted) throw new Error('扩展正在处理其他操作')
    this.busy = this.apply(change)
    this.storeChanged()
    try { await this.busy } finally {
      this.busy = undefined
      this.storeChanged()
      this.publish()
    }
    return this.list()
  }

  private async apply(change: ExtensionChange) {
    if (change.type === 'store') return this.install('store', webStoreId(change.value))
    if (change.type === 'install') {
      const folder = change.source === 'folder'
      const result = await dialog.showOpenDialog(this.win, {
        properties: [folder ? 'openDirectory' : 'openFile'],
        filters: folder ? [] : [{ name: 'Chrome 扩展', extensions: ['crx', 'zip'] }]
      })
      const path = result.filePaths[0]
      if (!path || result.canceled) return
      return this.install(folder ? 'folder' : /\.crx$/i.test(path) ? 'crx' : 'zip', path)
    }
    const record = this.records.find(r => r.id === change.id)
    if (!record) throw new Error('未找到扩展')
    switch (change.type) {
      case 'pin': {
        const records = this.records.map(r => r === record ? { ...r, pinned: !r.pinned } : r)
        atomicWrite(this.file, records)
        this.records = records
        break
      }
      case 'toggle': return this.replace({ ...record, enabled: !this.ses.extensions.getExtension(record.id) }, record)
      case 'reload': return this.replace({ ...record, enabled: true }, record)
      case 'update': return this.install(record.source, record.path, record)
      case 'options': return this.open(record.id, true)
      case 'run': return this.open(record.id, false)
      case 'remove': {
        const { response } = await dialog.showMessageBox(this.win, {
          message: '移除「' + record.name + '」？', detail: '将删除已安装的副本，保留原始文件。',
          buttons: ['取消', '移除'], defaultId: 0, cancelId: 0
        })
        if (response === 1) await this.replace(undefined, record)
        break
      }
    }
  }

  async dispose(reset: boolean) {
    this.abort.abort()
    for (const window of this.windows.keys()) if (!window.isDestroyed()) window.destroy()
    await this.busy?.catch(() => {})
    for (const record of this.records) {
      this.unload(record.id)
      if (reset) await this.erase(record)
    }
    if (reset) await rm(this.file, { force: true })
    this.runtime.dispose()
  }
}
