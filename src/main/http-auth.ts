import { randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'
import type { HttpAuthCredentials, HttpAuthPrompt, HttpAuthScope } from '../shared/types'
import type { LoginAccounts } from './login-accounts'

type PasswordStore = Pick<LoginAccounts, 'httpAuthOptions' | 'httpPassword' | 'saveHttpPassword'>

// 每个网页视图独立持有认证回调。已保存的密码只在主进程内交给对应请求。
export function bindHttpAuth(wc: WebContents, allowed: () => boolean, show: () => void, store?: PasswordStore) {
  let origin: string | undefined
  let pending: { prompt: HttpAuthPrompt; scope: HttpAuthScope; callback: (username?: string, password?: string) => void } | undefined
  let submitted: { scope: HttpAuthScope; username: string; password: string } | undefined

  function cancel() {
    const request = pending
    pending = undefined
    submitted = undefined
    request?.callback()
  }

  function navigating(event: { isMainFrame: boolean; isSameDocument: boolean; url: string }, redirect = false) {
    if (!event.isMainFrame || event.isSameDocument) return
    const url = URL.parse(event.url)
    const next = url && /^https?:$/.test(url.protocol) ? url.origin : undefined
    if (!redirect || next !== origin || pending) cancel()
    origin = next
  }
  wc.on('did-start-navigation', event => navigating(event))
  wc.on('did-redirect-navigation', event => navigating(event, true))
  wc.on('did-navigate', (_event, url, status) => {
    // 认证失败会重新挑战或返回错误页。只在本次同源导航成功提交后保存。
    const login = submitted
    submitted = undefined
    if (login && allowed() && status >= 200 && status < 300 && URL.parse(url)?.origin === login.scope.origin) {
      store?.saveHttpPassword(login.scope, login.username, login.password)
    }
  })
  wc.on('did-stop-loading', () => {
    origin = undefined
    cancel()
  })
  wc.on('destroyed', cancel)
  wc.on('login', (event, details, auth, callback) => {
    // 只处理主页面导航到的站点，代理和跨站嵌入内容不能借用该登录框。
    if (!allowed() || pending || auth.isProxy || !details.isRequestForNavigation ||
        !origin || URL.parse(details.url)?.origin !== origin) return
    event.preventDefault()
    submitted = undefined
    const scheme = auth.scheme.toUpperCase()
    const scope = { origin, auth: { scheme, realm: auth.realm ?? '' } }
    const prompt = {
      requestId: randomUUID(), origin, scheme, retry: !details.firstAuthAttempt,
      ...(auth.realm && { realm: auth.realm }), ...store?.httpAuthOptions(scope)
    }
    pending = { prompt, scope, callback }
    show()
  })

  return {
    get prompt() { return pending?.prompt },
    cancel,
    respond(requestId: string, credentials?: HttpAuthCredentials) {
      if (!pending || pending.prompt.requestId !== requestId) return
      if (!allowed() || !credentials || typeof credentials.username !== 'string') return cancel()
      const { prompt, scope, callback } = pending
      const { username } = credentials
      let password: string | undefined
      if ('useSaved' in credentials) {
        if (credentials.useSaved !== true || !prompt.saved?.some(a => a.name === username && a.hasPassword)) return cancel()
        password = store?.httpPassword(scope, username)
        if (password === undefined) return cancel()
      } else {
        password = credentials.password
        if (typeof password !== 'string') return cancel()
        if (credentials.remember === true && prompt.offerSave && password) submitted = { scope, username, password }
      }
      pending = undefined
      callback(username, password)
    }
  }
}
