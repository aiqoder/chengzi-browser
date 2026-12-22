import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { dialog, Menu, type BrowserWindow, type IpcMainEvent, type WebContentsView } from 'electron'
import type { HttpAuthScope, LoginChange, LoginKey, LoginSettings } from '../shared/types'
import { atomicWrite } from './browser-store'
import { storage } from './secure-storage'

type Account = LoginKey & { password?: string }
type Vault = { offerSave: boolean; autofill: boolean; accounts: Account[] }
const perSiteLimit = 10
const accountLimit = 500
const limitMessage = '已达保存上限（每站 10 个，共 500 个），请先在密码管理中删除不再使用的账号'

function validName(name: unknown): name is string {
  return typeof name === 'string' && name.length > 0 && name.length <= 254 &&
    name === name.trim() && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name)
}

function validPassword(password: unknown): password is string {
  return typeof password === 'string' && password.length > 0 && password.length <= 4096 && !/[\r\n]/.test(password)
}

// 网站认证的密码不能填入同源网页表单，也不能跨认证方式或保护域使用。
function sameScope(a: Account, key: Omit<LoginKey, 'name'>) {
  return a.origin === key.origin && a.auth?.scheme === key.auth?.scheme && a.auth?.realm === key.auth?.realm
}

function matches(key: LoginKey) {
  return (a: Account) => sameScope(a, key) && a.name === key.name
}

function read(file: string): Vault {
  let data: string
  try { data = readFileSync(file, 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { offerSave: true, autofill: true, accounts: [] }
    throw error
  }
  const decoded = JSON.parse(storage().decryptString(Buffer.from(JSON.parse(data), 'base64')))
  // 旧版只保存账号数组，不要求重新录入。
  const vault = Array.isArray(decoded) ? { autofill: true, accounts: decoded } : decoded
  if (typeof vault?.autofill !== 'boolean' || !Array.isArray(vault.accounts) ||
      !vault.accounts.every((a: Account) => typeof a?.origin === 'string' && validName(a.name) &&
        (a.auth === undefined || (typeof a.auth?.scheme === 'string' && typeof a.auth.realm === 'string')) &&
        (a.password === undefined || validPassword(a.password)))) throw new Error('账号记录格式错误')
  return { ...vault, offerSave: vault.offerSave !== false }
}

function write(file: string, vault: Vault) {
  if (!vault.accounts.length && vault.autofill && vault.offerSave) return rmSync(file, { force: true })
  const encrypted = storage().encryptString(JSON.stringify(vault)).toString('base64')
  atomicWrite(file, encrypted)
}

// 密码可能是用户仅存的副本。达到上限时提示清理，不能静默淘汰。
function remember(vault: Vault, account: Account) {
  const same = matches(account)
  const other = vault.accounts.filter(a => !same(a))
  if (other.length >= accountLimit || other.filter(a => a.origin === account.origin).length >= perSiteLimit) {
    throw new Error(limitMessage)
  }
  vault.accounts = [account, ...other]
}

export class LoginAccounts {
  constructor(private win: BrowserWindow, private directory: string) {}

  private file() {
    return join(this.directory, 'login-accounts-p_default.json')
  }

  clear() {
    const file = this.file()
    write(file, { ...read(file), accounts: [] })
    rmSync(`${file}.tmp`, { force: true })
  }

  // 仅应用窗口主框架可调用，列表和写入结果均不返回密码。
  settings(change?: LoginChange): LoginSettings {
    const file = this.file()
    const vault = read(file)
    if (change) {
      if ((change.action === 'autofill' || change.action === 'offerSave') && typeof change.enabled === 'boolean') {
        vault[change.action] = change.enabled
      } else if (change.action === 'forgetPassword') {
        const account = vault.accounts.find(matches(change))
        if (account) delete account.password
      } else if (change.action === 'remove') {
        const same = matches(change)
        vault.accounts = vault.accounts.filter(a => !same(a))
      } else if (change.action === 'add' || change.action === 'update') {
        const { origin, name, password, auth } = change
        const url = typeof origin === 'string' && URL.parse(origin)
        if (!url || !/^https?:$/.test(url.protocol) || url.origin !== origin) throw new Error('请输入有效的 HTTP 或 HTTPS 网站')
        if (!validName(name) || !validPassword(password)) throw new Error('请检查账号和密码')
        if (change.action === 'add' && auth !== undefined) throw new Error('请通过网站认证对话框添加账号')
        const existing = vault.accounts.find(matches(change))
        if (change.action === 'add' && existing) throw new Error('该账号已保存，请在列表中修改密码')
        if (change.action === 'update' && !existing) throw new Error('该账号已删除')
        remember(vault, { origin, name, password, auth: existing?.auth })
      } else throw new Error('无效的操作')
      write(file, vault)
    }
    return {
      offerSave: vault.offerSave,
      autofill: vault.autofill,
      accounts: vault.accounts.map(({ origin, name, password, auth }) => ({ origin, name, auth, hasPassword: !!password }))
    }
  }

  httpAuthOptions(scope: HttpAuthScope) {
    try {
      const { offerSave, autofill, accounts } = read(this.file())
      const saved = accounts.filter(a => sameScope(a, scope)).map(a => ({ name: a.name, hasPassword: !!a.password }))
      return { offerSave, autofill, saved }
    } catch (error) { this.failed(error) }
  }

  httpPassword(scope: HttpAuthScope, name: string) {
    try {
      return read(this.file()).accounts.find(matches({ ...scope, name }))?.password
    } catch (error) { this.failed(error) }
  }

  saveHttpPassword(scope: HttpAuthScope, name: string, password: string) {
    if (!validName(name) || !validPassword(password)) return
    try {
      const file = this.file()
      const vault = read(file)
      if (!vault.offerSave) return
      remember(vault, { ...scope, name, password })
      write(file, vault)
    } catch (error) { this.failed(error) }
  }

  private failed(error: unknown) {
    if (!this.win.isDestroyed()) void dialog.showMessageBox(this.win, {
      type: 'warning', message: '无法读写登录账号和密码',
      detail: error instanceof Error && error.message === limitMessage ? limitMessage
        : '请检查系统密钥库是否已解锁，以及浏览器数据目录的读写权限。'
    })
  }

  bind(view: WebContentsView, currentDoc: () => string | undefined) {
    const file = this.file()
    const wc = view.webContents
    const source = (event: IpcMainEvent) => {
      if (!currentDoc() || event.senderFrame !== wc.mainFrame || !wc.isFocused()) return
      const url = URL.parse(wc.getURL())
      if (url && /^https?:$/.test(url.protocol) && url.origin === wc.mainFrame.origin) return url.origin
    }

    let prompting = false
    wc.ipc.on('account:submit', async (event, name: unknown, submitted?: unknown, manual = false) => {
      const origin = source(event)
      if (!origin || prompting) return
      if (manual && (!validName(name) || !validPassword(submitted))) {
        return dialog.showMessageBox(this.win, {
          message: '无法记住此密码',
          detail: '请在同一登录表单中填写账号和密码。若网站使用分步登录或特殊表单，可在「设置 → 密码管理」手动添加。'
        })
      }
      if (!validName(name)) return
      if (submitted !== undefined && !validPassword(submitted)) return
      let password = submitted
      prompting = true
      try {
        const find = matches({ origin, name })
        let vault = read(file)
        if (!manual && !vault.offerSave) return
        const saved = vault.accounts.find(find)
        if (manual && saved?.password === password) {
          await dialog.showMessageBox(this.win, { message: '已记住此密码', detail: `${origin}\n${name}` })
          return
        }
        if (!saved || (password && password !== saved.password)) {
          const save = saved?.password ? '更新密码' : password ? '记住密码' : '记住账号'
          const insecure = !!password && origin.startsWith('http:')
          const detail = password
            ? '账号和密码将加密保存在本机。' + (manual ? '此操作不会提交登录表单。' : '请确认登录成功后再保存。')
            : '仅在本机加密保存账号，不保存密码或验证码。'
          const { response } = await dialog.showMessageBox(this.win, {
            type: insecure ? 'warning' : 'question',
            message: `${save}？`,
            detail: `${origin}\n${name}\n\n${detail}` + (insecure ? '\nHTTP 连接未加密，登录时密码可能被截获。' : ''),
            buttons: password && !saved && !manual ? [save, '暂不保存', '仅记住账号'] : [save, '暂不保存'],
            defaultId: 0, cancelId: 1
          })
          if ((response !== 0 && response !== 2) || wc.isDestroyed() || !currentDoc()) return
          if (response === 2) password = undefined
          // 登录可能已跳转，沿用提交时的站点，避免覆盖弹窗期间的更改。
          vault = read(file)
          const latest = vault.accounts.find(find)
          if (!!latest !== !!saved || latest?.password !== saved?.password) return
        } else if (vault.accounts.find(a => sameScope(a, { origin })) === saved) return
        remember(vault, { origin, name, password: password ?? saved?.password })
        write(file, vault)
      } catch (error) { this.failed(error) } finally { prompting = false }
    })

    wc.ipc.on('account:choose', (event, request: number, x: number, y: number,
      paired: boolean, automatic: boolean, username: string) => {
      const origin = source(event)
      if (!origin || !Number.isSafeInteger(request) || !Number.isFinite(x) || !Number.isFinite(y)) return
      const doc = currentDoc()
      const valid = () => doc === currentDoc() && source(event) === origin
      const bounds = view.getBounds()
      const zoom = wc.getZoomFactor()
      if (x < 0 || y < 0 || x * zoom >= bounds.width || y * zoom > bounds.height) return
      try {
        const vault = read(file)
        const accounts = vault.accounts.filter(a => sameScope(a, { origin }))
        if (!accounts.length) return
        const withPassword = paired === true
        const fill = (account: Account) => {
          if (valid()) event.reply('account:fill', request, origin, account.name, withPassword ? account.password : undefined)
        }
        const single = username ? accounts.find(a => a.name === username) : accounts.length === 1 && accounts[0]
        if (automatic && vault.autofill && withPassword && single && single.password) return fill(single)
        const label = (name: string) => process.platform === 'darwin' ? name : name.replaceAll('&', '&&')
        const names = accounts.map(a => a.name)
        const menu = Menu.buildFromTemplate([
          { label: `登录账号 · ${origin}`, enabled: false },
          ...names.map(name => ({
            label: label(name), click: () => {
              if (!valid()) return
              try {
                const account = read(file).accounts.find(matches({ origin, name }))
                if (account) fill(account)
              } catch (error) { this.failed(error) }
            }
          })),
          { type: 'separator' },
          { label: '移除已保存的账号', submenu: names.map(name => ({
            label: label(name), click: async () => {
              if (!valid()) return
              const { response } = await dialog.showMessageBox(this.win, {
                message: '删除已保存的账号及密码？', detail: `${origin}\n${name}`,
                buttons: ['取消', '删除'], defaultId: 0, cancelId: 0
              })
              if (response !== 1 || doc !== currentDoc()) return
              try { this.settings({ action: 'remove', origin, name }) }
              catch (error) { this.failed(error) }
            }
          })) }
        ])
        menu.popup({ window: this.win, x: bounds.x + Math.round(x * zoom), y: bounds.y + Math.round(y * zoom) })
      } catch (error) { this.failed(error) }
    })
  }
}
