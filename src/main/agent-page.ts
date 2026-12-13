import type { WebContents } from 'electron'

export type PageAction = 'elements' | 'inspect' | 'click' | 'fill' | 'select' | 'scroll' | 'media' | 'download' | 'diagnostics'
interface Command {
  action: PageAction
  argument: string
  value: string
  turn: string
  expected: string
  preview: boolean
  expires: number
}
interface Reply {
  data?: unknown
  error?: string
  // These two fields never go back to the model.
  confirmation?: string
  download?: string
}

// Serialized into a dedicated isolated world. Never interpolate a selector or
// executable expression supplied by the model. Keep node identities off the DOM.
function operate({ action, argument, value, turn, expected, preview, expires }: Command): Reply {
  if (location.href !== expected || !document.body || Date.now() > expires) return { error: '页面已变化或操作已超时' }
  const clean = (s: string) => s.replace(/[\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim().slice(0, 100)
  const visible = (el: HTMLElement) => {
    if (!el.isConnected || el.ownerDocument !== document ||
        el.closest('[hidden],[inert],[aria-hidden=true],[contenteditable],iframe,object') ||
        !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
    const box = el.getBoundingClientRect()
    return box.width > 0 && box.height > 0
  }
  if (action === 'scroll') {
    const before = Math.round(scrollY)
    const distance = Math.round(innerHeight * 0.8)
    const top = argument === 'top' ? 0 : argument === 'bottom' ? document.documentElement.scrollHeight :
      before + (argument === 'up' ? -distance : distance)
    window.scrollTo({ top, behavior: 'instant' })
    return { data: { before, after: Math.round(scrollY), height: document.documentElement.scrollHeight } }
  }
  if (action === 'diagnostics') {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[]
    const counts: Record<string, number> = Object.create(null)
    let failed = 0, slow = 0, hls = 0, segments = 0
    for (const r of resources) {
      const type = r.initiatorType || 'other'
      counts[type] = (counts[type] ?? 0) + 1
      if (r.duration >= 1000) slow++
      if (r.responseStatus >= 400) failed++
      const path = r.name.split(/[?#]/, 1)[0]
      if (/\.m3u8$/i.test(path)) hls++
      if (/\.(ts|m4s)$/i.test(path)) segments++
    }
    return { data: {
      readyState: document.readyState, viewport: [innerWidth, innerHeight],
      domReadyMs: Math.round(nav?.domContentLoadedEventEnd ?? 0), loadMs: Math.round(nav?.loadEventEnd ?? 0),
      observedResources: resources.length, counts, httpErrorsObserved: failed, slowerThan1s: slow,
      playlistHints: hls, segmentHints: segments
    } }
  }

  const label = (el: HTMLElement) => {
    const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
    return clean(el.getAttribute('aria-label') || (field && el.labels?.[0]?.innerText) ||
      (field && el.getAttribute('placeholder')) || el.title || (!field && el.innerText) || '')
  }
  const sensitive = (el: HTMLElement) => {
    if (el instanceof HTMLInputElement && !['text', 'search', 'checkbox', 'radio', 'button', 'submit'].includes(el.type)) return true
    const hint = [el.id, el.getAttribute('name'), el.getAttribute('autocomplete'), el.getAttribute('placeholder'), label(el)].join(' ')
    return /password|passcode|passwd|secret|token|auth|login|username|one.time|otp|captcha|credit|card.number|cc-|cvv|cvc|api.?key|密码|口令|密钥|验证码|登录|银行卡|信用卡|身份证/i.test(hint) ||
      !!el.closest('form')?.querySelector('input[type=password],input[autocomplete=one-time-code]')
  }
  const mediaUrl = (el: HTMLMediaElement) => {
    const url = URL.parse(el.currentSrc || el.src)
    if (el.mediaKeys || !url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
        !/\.(mp4|webm|ogg|mp3|m4a)$/i.test(url.pathname)) return ''
    return url.href
  }
  const fingerprint = (el: HTMLElement) => JSON.stringify([el.tagName, label(el), el.getAttribute('role'),
    el.getAttribute('type'), el.getAttribute('name'), el.getAttribute('formaction'), el.closest('form')?.action,
    el instanceof HTMLAnchorElement ? el.href : null,
    el instanceof HTMLMediaElement ? mediaUrl(el) : null])
  type Saved = { node: WeakRef<HTMLElement>; fingerprint: string }
  const world = globalThis as typeof globalThis & { agentRefs?: { turn: string; nodes: Map<string, Saved> } }
  if (action === 'elements' || action === 'media') {
    const nodes = new Map<string, Saved>()
    world.agentRefs = { turn, nodes }
    const items: object[] = []
    const prefix = crypto.getRandomValues(new Uint32Array(1))[0].toString(36)
    const selector = action === 'media' ? 'video,audio' :
      'a[href],button,input,textarea,select,summary,[role=button],[role=link],[role=tab],[role=checkbox],[role=menuitem],[role=switch]'
    const candidates = document.querySelectorAll<HTMLElement>(selector)
    for (let i = 0; i < Math.min(4000, candidates.length); i++) {
      const el = candidates[i]
      if (!(el instanceof HTMLElement) || !visible(el) || sensitive(el)) continue
      const name = label(el)
      if (argument && !name.toLowerCase().includes(argument.toLowerCase())) continue
      const box = el.getBoundingClientRect()
      const inView = box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth
      if (!inView && !argument && action === 'elements') continue
      const ref = `${prefix}-${items.length + 1}`
      nodes.set(ref, { node: new WeakRef(el), fingerprint: fingerprint(el) })
      if (el instanceof HTMLMediaElement) {
        const path = URL.parse(el.currentSrc || el.src)?.pathname ?? ''
        items.push({ ref, name, kind: el.localName, inView, playing: !el.paused, seconds: Math.round(el.currentTime),
          duration: Number.isFinite(el.duration) ? Math.round(el.duration) : null,
          size: el instanceof HTMLVideoElement ? [el.videoWidth, el.videoHeight] : undefined,
          source: el.mediaKeys ? 'protected' : el.currentSrc.startsWith('blob:') ? 'blob' :
            /\.m3u8$/i.test(path) ? 'HLS' : mediaUrl(el) ? 'direct' : 'unknown' })
      } else {
        items.push({ ref, name, inView, role: clean(el.getAttribute('role') || (el instanceof HTMLInputElement ? el.type : el.localName)),
          disabled: el.matches(':disabled,[aria-disabled=true]'),
          checked: el instanceof HTMLInputElement && ['checkbox', 'radio'].includes(el.type) ? el.checked : undefined,
          expanded: el.hasAttribute('aria-expanded') ? el.getAttribute('aria-expanded') === 'true' : undefined })
      }
      if (items.length === 60) break
    }
    return { data: { items, limited: items.length === 60 || candidates.length > 4000 } }
  }

  const saved = world.agentRefs?.turn === turn && world.agentRefs.nodes.get(argument)
  const el = saved && saved.node.deref()
  if (!el || !visible(el) || sensitive(el) || fingerprint(el) !== saved.fingerprint) {
    return { error: '目标已变化，请重新查询 elements 或 media，勿复用旧引用' }
  }
  if (action === 'inspect') {
    const style = getComputedStyle(el)
    const { x, y, width, height } = el.getBoundingClientRect()
    return { data: { name: label(el), tag: el.localName, box: [x, y, width, height].map(Math.round),
      display: style.display, color: style.color, background: style.backgroundColor, fontSize: style.fontSize,
      options: el instanceof HTMLSelectElement ? Array.from(el.options).slice(0, 40).map(o => clean(o.label)) : undefined } }
  }
  if (el.matches(':disabled,[aria-disabled=true]')) {
    return { error: '该控件不可操作' }
  }
  const name = label(el) || el.localName
  if (action === 'download' && el instanceof HTMLMediaElement) {
    const url = mediaUrl(el)
    if (!url) return { error: '没有可直接下载的媒体文件，不支持分片、blob 或受保护的媒体' }
    return preview ? { confirmation: `下载媒体「${name}」\n来源：${new URL(url).origin}` } : { download: url }
  }
  if (action === 'fill' && (el instanceof HTMLTextAreaElement ||
      (el instanceof HTMLInputElement && ['text', 'search'].includes(el.type)))) {
    if (el.readOnly || (el.maxLength >= 0 && value.length > el.maxLength)) return { error: '字段只读或内容超过长度限制' }
    if (preview) return { confirmation: `填写「${name}」：${value}` }
    el.value = value
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
    return el.value === value ? { data: { filled: true } } : { error: '页面未接受该文本，请核对输入框' }
  }
  if (action === 'select' && el instanceof HTMLSelectElement) {
    const matches = Array.from(el.options).filter(o => clean(o.label) === value && !o.matches(':disabled'))
    if (matches.length !== 1) return { error: '选项不存在或名称重复，请用 inspect 核对' }
    if (preview) return { confirmation: `选择「${name}」中的「${value}」` }
    el.selectedIndex = matches[0].index
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
    return el.selectedIndex === matches[0].index ? { data: { selected: true } } : { error: '页面未接受该选项，请核对下拉框' }
  }
  if (action !== 'click' || el instanceof HTMLMediaElement) return { error: '控件不支持该操作' }
  if (el instanceof HTMLAnchorElement && !['http:', 'https:'].includes(el.protocol)) return { error: '不支持该链接类型' }
  if (preview) return { confirmation: `点击「${name}」${el instanceof HTMLAnchorElement ? `\n链接站点：${el.origin}` : ''}\n此操作可能提交表单或更改网站数据。` }
  el.scrollIntoView({ block: 'center', behavior: 'instant' })
  const box = el.getBoundingClientRect()
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
  if (!hit || !el.contains(hit)) return { error: '目标被遮挡或不在可见区域，请重新查看页面' }
  el.click()
  return { data: { clicked: true, verify: '已发出点击，请重新查看页面验证效果' } }
}

export async function runPageCommand(wc: WebContents, command: Command): Promise<Reply> {
  const code = `(${operate.toString()})(${JSON.stringify(command)})`
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      wc.executeJavaScriptInIsolatedWorld(1002, [{ code }]) as Promise<Reply>,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error()), 8000)
      })
    ])
  } catch {
    throw new Error('网页操作超时或页面已跳转，请核对页面状态，勿重复提交')
  } finally {
    clearTimeout(timer)
  }
}
