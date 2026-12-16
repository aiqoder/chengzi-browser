import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { dialog, Menu, type BrowserWindow, type IpcMainEvent, type WebContentsView } from 'electron'
import { atomicWrite, persistentId } from './browser-profiles'
import { storage } from './secure-storage'

type Account = { origin: string; name: string }
const perSiteLimit = 10
const profileLimit = 500

function validName(name: unknown): name is string {
  return typeof name === 'string' && name.length > 0 && name.length <= 254 &&
    name === name.trim() && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name)
}

function read(file: string): Account[] {
  let data: string
  try { data = readFileSync(file, 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const records = JSON.parse(storage().decryptString(Buffer.from(JSON.parse(data), 'base64')))
  if (!Array.isArray(records) || !records.every(a => typeof a?.origin === 'string' && validName(a.name))) {
    throw new Error('账号记录格式错误')
  }
  return records
}

function write(file: string, records: Account[]) {
  if (!records.length) return rmSync(file, { force: true })
  const encrypted = storage().encryptString(JSON.stringify(records)).toString('base64')
  atomicWrite(file, encrypted)
}

export class LoginAccounts {
  constructor(private win: BrowserWindow, private directory: string) {}

  private file(profile: string) {
    if (!persistentId.test(profile)) throw new Error('无效的账号空间')
    return join(this.directory, `login-accounts-${profile}.json`)
  }

  clear(profile: string) {
    const file = this.file(profile)
    rmSync(file, { force: true })
    rmSync(`${file}.tmp`, { force: true })
  }

  private failed() {
    if (!this.win.isDestroyed()) void dialog.showMessageBox(this.win, {
      type: 'warning', message: '无法读写登录账号', detail: '请检查系统密钥库是否已解锁，以及浏览器数据目录的读写权限。'
    })
  }

  bind(view: WebContentsView, profile: string, currentDoc: () => string | undefined) {
    const file = this.file(profile)
    const wc = view.webContents
    // 站点和空间只由主进程决定。网页拿不到账号列表，只有用户选中的一项会回填。
    const source = (event: IpcMainEvent) => {
      if (!currentDoc() || event.senderFrame !== wc.mainFrame || !wc.isFocused()) return
      const url = URL.parse(wc.getURL())
      if (url && /^https?:$/.test(url.protocol) && url.origin === wc.mainFrame.origin) return url.origin
    }

    let prompting = false
    wc.ipc.on('account:submit', async (event, name: unknown) => {
      const origin = source(event)
      if (!origin || prompting || !validName(name)) return
      prompting = true
      try {
        const matches = (a: Account) => a.origin === origin && a.name === name
        let records = read(file)
        if (records.find(a => a.origin === origin)?.name === name) return
        if (!records.some(matches)) {
          const { response } = await dialog.showMessageBox(this.win, {
            message: '在此空间记住登录账号？',
            detail: `${origin}\n${name}\n\n仅在本机加密保存账号，不保存密码或验证码。`,
            buttons: ['记住账号', '暂不保存'], defaultId: 0, cancelId: 1
          })
          // 登录通常会跳转，仍归入提交时的站点。空间清理或标签关闭后不再写入。
          if (response !== 0 || wc.isDestroyed() || !currentDoc()) return
          records = read(file)
        }
        const recent = [{ origin, name }]
        let siteCount = 1
        for (const account of records) {
          if (matches(account)) continue
          if (account.origin === origin && ++siteCount > perSiteLimit) continue
          recent.push(account)
          if (recent.length === profileLimit) break
        }
        write(file, recent)
      } catch { this.failed() } finally { prompting = false }
    })

    wc.ipc.on('account:choose', (event, request: number, x: number, y: number) => {
      const origin = source(event)
      if (!origin || !Number.isSafeInteger(request) || !Number.isFinite(x) || !Number.isFinite(y)) return
      const doc = currentDoc()
      const valid = () => doc === currentDoc() && source(event) === origin
      const bounds = view.getBounds()
      const zoom = wc.getZoomFactor()
      if (x < 0 || y < 0 || x * zoom >= bounds.width || y * zoom > bounds.height) return
      try {
        const names = read(file).filter(a => a.origin === origin).map(a => a.name)
        if (!names.length) return
        const label = (name: string) => process.platform === 'darwin' ? name : name.replaceAll('&', '&&')
        const menu = Menu.buildFromTemplate([
          { label: `登录账号 · ${new URL(origin).host}`, enabled: false },
          ...names.map(name => ({
            label: label(name), click: () => {
              if (valid()) event.reply('account:fill', request, name)
            }
          })),
          { type: 'separator' },
          { label: '移除已保存的账号', submenu: names.map(name => ({
            label: label(name), click: () => {
              if (!valid()) return
              try { write(file, read(file).filter(a => a.origin !== origin || a.name !== name)) }
              catch { this.failed() }
            }
          })) }
        ])
        menu.popup({ window: this.win, x: bounds.x + Math.round(x * zoom), y: bounds.y + Math.round(y * zoom) })
      } catch { this.failed() }
    })
  }
}
