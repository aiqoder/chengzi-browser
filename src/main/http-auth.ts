import { randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'
import type { HttpAuthPrompt } from '../shared/types'

// 每个网页视图独立持有认证回调。只有提示信息可以进入主窗口状态。
export function bindHttpAuth(wc: WebContents, allowed: () => boolean, show: () => void) {
  let origin: string | undefined
  let pending: { prompt: HttpAuthPrompt; callback: (username?: string, password?: string) => void } | undefined

  function cancel() {
    const request = pending
    pending = undefined
    request?.callback()
  }

  function navigating(event: { isMainFrame: boolean; isSameDocument: boolean; url: string }) {
    if (!event.isMainFrame || event.isSameDocument) return
    cancel()
    const url = URL.parse(event.url)
    origin = url && /^https?:$/.test(url.protocol) ? url.origin : undefined
  }
  wc.on('did-start-navigation', navigating)
  wc.on('did-redirect-navigation', navigating)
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
    const prompt = { requestId: randomUUID(), origin, scheme: auth.scheme.toUpperCase(), retry: !details.firstAuthAttempt }
    pending = { prompt, callback }
    show()
  })

  return {
    get prompt() { return pending?.prompt },
    cancel,
    respond(requestId: string, credentials?: { username: string; password: string }) {
      if (!pending || pending.prompt.requestId !== requestId) return
      if (!allowed() || !credentials || typeof credentials.username !== 'string' ||
          typeof credentials.password !== 'string') return cancel()
      const { callback } = pending
      pending = undefined
      callback(credentials.username, credentials.password)
    }
  }
}
