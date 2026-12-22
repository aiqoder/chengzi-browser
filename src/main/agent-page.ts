import type { WebContents } from 'electron'
import type { AgentTarget } from '../shared/types'

export type PageAction =
  | 'snapshot' | 'elements' | 'query' | 'find' | 'get' | 'inspect' | 'styles' | 'box' | 'state'
  | 'click' | 'dblclick' | 'hover' | 'focus' | 'fill' | 'fillForm' | 'select' | 'check' | 'uncheck'
  | 'scroll' | 'scrollIntoView' | 'media' | 'download' | 'diagnostics' | 'tag' | 'untag' | 'screenshotBox'

export interface Command {
  action: PageAction
  argument: string
  value: string
  turn: string
  /**
   * 期望的文档身份（`performance.timeOrigin`），null 表示这份文档上还没跑过命令。
   * ref 与 DOM 都绑在文档上：同文档内的 SPA 路由变化不影响它们，
   * 跨文档导航或刷新才让它们全部失效。用 URL 判定会把前一种情况误判成失效。
   */
  since: number | null
  expires: number
}

export interface Reply {
  data?: unknown
  error?: string
  /** 执行时所在文档的身份，主进程据此确认后续命令仍落在同一份文档上。 */
  timeOrigin?: number
  /** Never goes back to the model. */
  download?: string
  highlight?: AgentTarget
}

/**
 * Serialized into an isolated world and re-parsed there. Keep this function
 * self-contained: no imports, no closure over main-process state, and never
 * interpolate a selector or expression supplied by the model into it.
 * Node identities stay inside this world; the model only ever sees refs.
 *
 * 身份判定用文档而不是 URL：`performance.timeOrigin` 在文档创建时定下来，
 * SPA 的 pushState 不会变，刷新或跨文档导航一定会变。这正好等于 ref 的
 * 真实生存期——同一文档里的路由切换，ref 仍然指向同一批节点。
 */
function operate({ action, argument, value, turn, since, expires }: Command, visual: Pick<Reply, 'highlight'>): Reply {
  if (!document.body || Date.now() > expires) {
    return { error: '页面已变化或操作已超时，请重新 snapshot' }
  }
  // performance.timeOrigin 在文档创建时定下，SPA 路由变化不会改，刷新或跨文档
  // 导航一定会改，正好等于 ref 的真实生存期。
  const timeOrigin = performance.timeOrigin
  if (since !== null && since !== timeOrigin) {
    return { error: '页面已变化（文档已替换），请重新 snapshot' }
  }
  const LIMIT = 26_000
  const clean = (input: string, size = 120) =>
    input.replace(/[\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim().slice(0, size)
  const visible = (el: Element) => {
    if (!el.isConnected || el.ownerDocument !== document) return false
    if (el.closest('[hidden],[inert],[aria-hidden=true],iframe,object')) return false
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
    const box = el.getBoundingClientRect()
    return box.width > 0 && box.height > 0
  }
  const INTERACTIVE = 'a[href],button,input,textarea,select,summary,label[for],' +
    '[role=button],[role=link],[role=tab],[role=checkbox],[role=radio],[role=switch],' +
    '[role=menuitem],[role=option],[role=combobox],[role=textbox],[role=searchbox],' +
    '[role=slider],[role=spinbutton],[contenteditable=true],[tabindex]:not([tabindex="-1"])'
  const SKIP = 'script,style,noscript,template,svg,canvas,head,link,meta'
  const label = (el: HTMLElement) => {
    const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
    const byLabel = field && (el as HTMLInputElement).labels?.[0]?.innerText
    const value = clean(
      el.getAttribute('aria-label') || el.getAttribute('aria-placeholder') ||
      (el instanceof HTMLInputElement && ['submit', 'button'].includes(el.type) ? el.value : '') ||
      byLabel || (field && el.getAttribute('placeholder')) ||
      el.getAttribute('title') || el.getAttribute('alt') ||
      (!field && (el.innerText || el.textContent)) || ''
    )
    return value
  }
  const role = (el: HTMLElement) => {
    const explicit = el.getAttribute('role')
    if (explicit) return explicit
    const tag = el.localName
    if (tag === 'a') return 'link'
    if (tag === 'button') return 'button'
    if (tag === 'select') return 'combobox'
    if (tag === 'textarea') return 'textbox'
    if (tag === 'summary') return 'disclosure'
    if (tag === 'img') return 'img'
    if (/^h[1-6]$/.test(tag)) return 'heading'
    if (tag === 'label') return 'label'
    if (tag === 'input') {
      const type = (el as HTMLInputElement).type
      if (['checkbox', 'radio', 'submit', 'button', 'reset', 'file', 'range', 'color'].includes(type)) return type
      if (type === 'search') return 'searchbox'
      return 'textbox'
    }
    return tag
  }
  const sensitive = (el: HTMLElement) => {
    if (el instanceof HTMLInputElement && ['password'].includes(el.type)) return true
    const hint = [el.id, el.getAttribute('name'), el.getAttribute('autocomplete'),
      el.getAttribute('placeholder'), label(el)].join(' ')
    return /password|passcode|passwd|secret|token|one.time|otp|captcha|credit|card.number|cc-|cvv|cvc|api.?key|密码|口令|密钥|验证码|银行卡|信用卡|身份证/i.test(hint)
  }
  const mediaUrl = (el: HTMLMediaElement) => {
    const url = URL.parse(el.currentSrc || el.src)
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) return ''
    return /\.(mp4|webm|ogg|mp3|m4a|mov|flac|wav)$/i.test(url.pathname) ? url.href : ''
  }
  const fingerprint = (el: HTMLElement) => JSON.stringify([
    el.localName, role(el), label(el), el.getAttribute('type'), el.getAttribute('name'),
    el.getAttribute('formaction'), el.closest('form')?.getAttribute('action'),
    el instanceof HTMLAnchorElement ? el.getAttribute('href') : null,
    el instanceof HTMLMediaElement ? mediaUrl(el) : null
  ])
  const state = (el: HTMLElement) => {
    const flags: string[] = []
    if (el.matches(':disabled,[aria-disabled=true]')) flags.push('disabled')
    if (el instanceof HTMLInputElement && ['checkbox', 'radio'].includes(el.type)) {
      flags.push(el.checked ? 'checked' : 'unchecked')
    } else if (el.hasAttribute('aria-checked')) {
      flags.push(`checked=${el.getAttribute('aria-checked')}`)
    }
    if (el.hasAttribute('aria-expanded')) flags.push(`expanded=${el.getAttribute('aria-expanded')}`)
    if (el.hasAttribute('aria-selected')) flags.push(`selected=${el.getAttribute('aria-selected')}`)
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
      const current = el instanceof HTMLSelectElement ? el.selectedOptions[0]?.label ?? '' : el.value
      if (current && !sensitive(el)) flags.push(`value="${clean(current, 60)}"`)
    }
    if (el.hasAttribute('readonly')) flags.push('readonly')
    if (el.hasAttribute('required')) flags.push('required')
    if (el instanceof HTMLAnchorElement && el.href) {
      const url = URL.parse(el.href)
      if (url) flags.push(`href=${url.origin}${url.pathname}`.slice(0, 120))
    }
    return flags.join(' ')
  }

  type Saved = { node: WeakRef<HTMLElement>; fingerprint: string }
  const world = globalThis as typeof globalThis & { agentRefs?: { turn: string; nodes: Map<string, Saved> } }
  const saved = world.agentRefs?.turn === turn ? world.agentRefs : undefined
  const resolve = (ref: string) => {
    const item = saved?.nodes.get(ref)
    if (!item) return null
    const el = item.node.deref()
    if (!el || !visible(el) || fingerprint(el) !== item.fingerprint) return null
    return el
  }
  const register = (nodes: Map<string, Saved>, el: HTMLElement, ref: string) => {
    nodes.set(ref, { node: new WeakRef(el), fingerprint: fingerprint(el) })
  }

  // 和动作共用已验证的节点。随命令回传坐标，不向网页注入可见元素或读取输入值。
  const highlight = (node: HTMLElement) => {
    const rect = node.getBoundingClientRect()
    if (!innerWidth || !innerHeight || !rect.width || !rect.height) return
    visual.highlight = {
      label: !node.matches(INTERACTIVE) || node.isContentEditable || sensitive(node) ? '' : label(node).slice(0, 32),
      x: rect.x / innerWidth, y: rect.y / innerHeight,
      width: rect.width / innerWidth, height: rect.height / innerHeight
    }
  }

  // ---- 导航与诊断类，不依赖 ref ----
  if (action === 'scroll') {
    const before = Math.round(scrollY)
    const distance = Math.round(innerHeight * 0.8)
    const direction = argument || 'down'
    const top = direction === 'top' ? 0
      : direction === 'bottom' ? document.documentElement.scrollHeight
      : before + (direction === 'up' ? -distance : distance)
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
      scroll: [Math.round(scrollX), Math.round(scrollY), document.documentElement.scrollHeight],
      domReadyMs: Math.round(nav?.domContentLoadedEventEnd ?? 0), loadMs: Math.round(nav?.loadEventEnd ?? 0),
      observedResources: resources.length, counts, httpErrorsObserved: failed, slowerThan1s: slow,
      playlistHints: hls, segmentHints: segments,
      forms: document.forms.length, frames: window.frames.length
    } }
  }
  if (action === 'screenshotBox') {
    // 不调用 query 或 tag，避免替换已有 ref 或在截图前修改网页。
    let node: Element | undefined | null
    if (value === 'ref') {
      node = resolve(argument)
      if (!node) return { error: '截图目标已变化，请重新 snapshot 获取 ref' }
    } else {
      try {
        node = document.querySelector(argument)
      } catch {
        return { error: '截图 CSS 选择器无效' }
      }
      if (!node) return { error: '没有匹配该选择器的元素，请用 query 核对' }
      if (!visible(node)) return { error: '选择器匹配的首个元素不可见或尺寸为零，请指定可见元素' }
    }
    const rect = node.getBoundingClientRect()
    const x = Math.max(0, Math.floor(rect.left + scrollX))
    const y = Math.max(0, Math.floor(rect.top + scrollY))
    const width = Math.ceil(rect.right + scrollX) - x
    const height = Math.ceil(rect.bottom + scrollY) - y
    if (width <= 0 || height <= 0) return { error: '截图目标位于页面范围外' }
    return { data: { x, y, width, height } }
  }
  if (action === 'query') {
    const prefix = crypto.getRandomValues(new Uint32Array(1))[0].toString(36)
    const nodes = new Map<string, Saved>()
    const items: Record<string, unknown>[] = []
    let list: NodeListOf<HTMLElement>
    try {
      list = document.querySelectorAll<HTMLElement>(argument || INTERACTIVE)
    } catch {
      return { error: `选择器无效：${clean(argument, 80)}` }
    }
    for (let i = 0; i < Math.min(3000, list.length) && items.length < 200; i++) {
      const el = list[i]
      if (!(el instanceof HTMLElement) || !visible(el)) continue
      const ref = `${prefix}-${items.length + 1}`
      register(nodes, el, ref)
      const box = el.getBoundingClientRect()
      items.push({
        ref, role: role(el), name: label(el), state: state(el),
        box: [box.x, box.y, box.width, box.height].map(Math.round),
        inView: box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth
      })
    }
    world.agentRefs = { turn, nodes }
    return { data: { count: items.length, items } }
  }
  if (action === 'tag') {
    const tagged = resolve(argument)
    if (!tagged) return { error: '目标已变化，请重新 snapshot 或 elements' }
    highlight(tagged)
    // 隔离世界与主世界共享 DOM：打一个一次性属性，CDP 就能用它定位同一个节点。
    const marker = `cz${crypto.getRandomValues(new Uint32Array(2)).join('')}`
    tagged.setAttribute('data-cz-node', marker)
    return { data: { marker, tag: tagged.localName, name: label(tagged) } }
  }
  if (action === 'untag') {
    for (const node of Array.from(document.querySelectorAll('[data-cz-node]'))) {
      node.removeAttribute('data-cz-node')
    }
    return { data: { cleared: true } }
  }

  // ---- 快照：可访问性风格的树，带 ref ----
  if (action === 'snapshot') {
    const flag = argument.trim().toLowerCase()
    const interactiveOnly = flag === 'interactive' || flag === '-i'
    const verbose = flag === 'verbose' || flag === 'full'
    const depthLimit = interactiveOnly ? 4 : verbose ? 40 : 24
    const prefix = crypto.getRandomValues(new Uint32Array(1))[0].toString(36)
    const nodes = new Map<string, Saved>()
    const lines: string[] = []
    let count = 0
    let visited = 0
    let truncated = false
    const push = (indent: number, text: string) => {
      if (lines.length >= (verbose ? 2400 : 900) || lines.join('\n').length > LIMIT) { truncated = true; return }
      lines.push(`${'  '.repeat(Math.min(indent, 12))}${text}`)
    }
    const walk = (el: HTMLElement, indent: number) => {
      if (truncated || indent > depthLimit) return
      if (++visited > 20_000) { truncated = true; return }
      if (el.matches(SKIP)) return
      if (el.matches('[hidden],[aria-hidden=true],[inert]')) return
      const style = getComputedStyle(el)
      if (style.display === 'none' || style.visibility === 'hidden') return
      const box = el.getBoundingClientRect()
      const hasBox = box.width > 0 && box.height > 0
      const kind = role(el)
      const isInteractive = el.matches(INTERACTIVE) && hasBox
      const isHeading = /^h[1-6]$/.test(el.localName)
      const isMedia = el instanceof HTMLMediaElement && hasBox
      const isImage = el instanceof HTMLImageElement && !!el.alt && hasBox
      let nextIndent = indent
      if (isInteractive || isHeading || isMedia || isImage) {
        if (interactiveOnly && !isInteractive) {
          // 只列可交互节点时，标题仍保留一层上下文
        } else {
          count++
          const name = label(el) || (isMedia ? `媒体 ${el.localName}` : '')
          if (isInteractive) {
            if (sensitive(el)) {
              push(indent, `- ${kind} "${name}" [已隐藏敏感字段]`)
            } else {
              const ref = `${prefix}-${count}`
              register(nodes, el, ref)
              const extra = state(el)
              push(indent, `- ${kind} "${name}" [ref=${ref}]${extra ? ` ${extra}` : ''}`)
            }
          } else if (isHeading) {
            push(indent, `- heading "${clean(el.innerText, 160)}" [level=${el.localName.slice(1)}]`)
          } else if (isMedia) {
            const media = el as HTMLMediaElement
            const kindName = media.localName
            push(indent, `- ${kindName} "${name}" [播放中=${!media.paused} 时长=${Number.isFinite(media.duration) ? Math.round(media.duration) : '?'}s]`)
          } else {
            push(indent, `- img "${clean((el as HTMLImageElement).alt, 120)}"`)
          }
          nextIndent = indent + 1
        }
      }
      const text = Array.from(el.childNodes)
        .filter(node => node.nodeType === Node.TEXT_NODE)
        .map(node => clean(node.textContent ?? '', 200))
        .filter(Boolean)
        .join(' ')
      if (!interactiveOnly && text && !isInteractive) push(nextIndent, `- text: ${text}`)
      for (const child of Array.from(el.children)) {
        if (child instanceof HTMLElement) walk(child, nextIndent)
        if (truncated) return
      }
    }
    walk(document.body, 0)
    world.agentRefs = { turn, nodes }
    return { data: {
      title: document.title.slice(0, 300),
      url: location.href,
      viewport: [innerWidth, innerHeight],
      scrollY: Math.round(scrollY),
      height: document.documentElement.scrollHeight,
      nodes: count,
      truncated,
      tree: lines.join('\n')
    } }
  }

  // ---- 平铺列出可交互控件（视口优先） ----
  if (action === 'elements' || action === 'find' || action === 'media') {
    const nodes = new Map<string, Saved>()
    const items: Record<string, unknown>[] = []
    const prefix = crypto.getRandomValues(new Uint32Array(1))[0].toString(36)
    const selector = action === 'media' ? 'video,audio'
      : action === 'find' ? (value || INTERACTIVE) : INTERACTIVE
    let list: NodeListOf<HTMLElement>
    try {
      list = document.querySelectorAll<HTMLElement>(selector)
    } catch {
      return { error: '选择器无效，find 的第二个参数应为 CSS 选择器' }
    }
    const needle = action === 'find' ? argument.toLowerCase() : ''
    for (let i = 0; i < Math.min(4000, list.length) && items.length < 80; i++) {
      const el = list[i]
      if (!(el instanceof HTMLElement) || !visible(el) || sensitive(el)) continue
      const name = label(el)
      if (needle && !name.toLowerCase().includes(needle) &&
          !(el.getAttribute('name') ?? '').toLowerCase().includes(needle)) continue
      const box = el.getBoundingClientRect()
      const inView = box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth
      if (!inView && !argument && action === 'elements') continue
      const ref = `${prefix}-${items.length + 1}`
      register(nodes, el, ref)
      if (el instanceof HTMLMediaElement) {
        const path = URL.parse(el.currentSrc || el.src)?.pathname ?? ''
        items.push({
          ref, name, kind: el.localName, inView, playing: !el.paused, seconds: Math.round(el.currentTime),
          duration: Number.isFinite(el.duration) ? Math.round(el.duration) : null,
          size: el instanceof HTMLVideoElement ? [el.videoWidth, el.videoHeight] : undefined,
          source: el.currentSrc.startsWith('blob:') ? 'blob'
            : /\.m3u8$/i.test(path) ? 'HLS' : mediaUrl(el) ? 'direct' : 'unknown'
        })
      } else {
        items.push({
          ref, name, role: role(el), state: state(el), inView,
          box: [box.x, box.y, box.width, box.height].map(Math.round)
        })
      }
    }
    world.agentRefs = { turn, nodes }
    return { data: {
      items, limited: items.length === 80 || list.length > 4000,
      hint: items.length ? undefined : '没有匹配的控件，可先用 snapshot 查看页面结构'
    } }
  }

  // ---- 需要 ref 的动作 ----
  const ref = argument
  const el = ref ? resolve(ref) : null
  if (el && !['click', 'dblclick', 'scrollIntoView'].includes(action)) highlight(el)

  // ---- download：接受网址或 ref，都不依赖页面里有没有可点的元素 ----
  //
  // 这里只负责「在页面里解析出真实媒体地址」，真正落盘由主进程的
  // browser-fetch 完成：它用 net.request + session cookies + referrer，
  // 既不缺 Referer/Cookie，也不受合成点击「每个文档只放行一次下载」的限制。
  if (action === 'download') {
    const direct = URL.parse(ref)
    const media = el instanceof HTMLMediaElement ? mediaUrl(el) : ''
    const anchor = el instanceof HTMLAnchorElement && el.href ? URL.parse(el.href) : null
    let url = ''
    if (direct && ['http:', 'https:'].includes(direct.protocol) && !direct.username && !direct.password) {
      url = direct.href
    } else if (media) {
      url = media
    } else if (anchor && ['http:', 'https:'].includes(anchor.protocol) && !anchor.username && !anchor.password) {
      url = anchor.href
    } else if (!ref || !el) {
      // 没给参数，或给的 ref 解析不到：自己找页面里的媒体
      url = Array.from(document.querySelectorAll<HTMLMediaElement>('video,audio'))
        .map(node => mediaUrl(node)).find(Boolean) ?? ''
    }

    if (!url) {
      if (el instanceof HTMLMediaElement) {
        const source = el.currentSrc || el.src || ''
        return { error: source.startsWith('blob:')
          ? '这个播放器用的是 blob: 流（MSE），地址不指向文件。用 eval 从播放页面的播放信息里取真实分片地址，再 download(网址)'
          : '这个媒体没有可直接下载的地址，可能是 HLS/DASH 分片或受保护内容' }
      }
      if (ref && /^[a-z][\w+.-]*:/i.test(ref)) {
        return { error: `download 只接受 http(s) 网址或页面里的 ref，收到的是 ${ref.slice(0, 60)}` }
      }
      if (el) return { error: `这个元素不是媒体或链接（${el.localName}），无法取下载地址` }
      return { error: '页面里没有可直接下载的媒体。请传 download(网址)，网址可先用 eval 从播放信息里取' }
    }

    // 只解析地址，不在这里触发下载。真正的落盘由主进程负责：
    // 合成点击没有用户手势，Chromium 每个文档只放行第一个下载，
    // 后续全部静默丢弃，反而让模型以为是「下载被拦住」。
    return { download: url }
  }

  if (action === 'get') {
    switch (ref) {
      case 'title': return { data: document.title.slice(0, 300) }
      case 'url': return { data: location.href }
      case 'text': return { data: document.body.innerText.slice(0, LIMIT) }
      case 'html': return { data: document.documentElement.outerHTML.slice(0, LIMIT) }
      case 'selection': {
        const selection = window.getSelection()
        const text = selection && !selection.isCollapsed ? selection.toString() : ''
        return { data: text.slice(0, 8000) }
      }
      default: break
    }
    if (!el) {
      if (ref && ref.startsWith('#')) {
        const found = document.querySelector(ref)
        if (!found) return { error: '没有匹配该选择器的元素' }
        return { data: { text: (found as HTMLElement).innerText?.slice(0, LIMIT), html: found.outerHTML.slice(0, 4000) } }
      }
      if (ref && /^[a-z0-9]+(?:[.#][\w-]+)*$/i.test(ref)) {
        const found = document.querySelectorAll(ref)
        if (found.length) {
          return { data: {
            count: found.length,
            first: Array.from(found).slice(0, 5).map(node => clean((node as HTMLElement).innerText ?? '', 200))
          } }
        }
      }
      return { error: '用法：get title|url|text|html|selection，或 target 传 ref 取控件内容，或传 CSS 选择器' }
    }
    if (value) return { data: { value: el.getAttribute(value) } }
    return { data: {
      role: role(el), name: label(el), text: clean(el.innerText ?? el.textContent ?? '', 4000),
      value: el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.value
        : el instanceof HTMLSelectElement ? el.selectedOptions[0]?.label : undefined,
      html: el.outerHTML.slice(0, 4000), state: state(el)
    } }
  }

  if (action === 'box') {
    if (!el) return { error: '需要有效的 ref，请先 snapshot' }
    const box = el.getBoundingClientRect()
    return { data: {
      x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height),
      centerX: Math.round(box.x + box.width / 2), centerY: Math.round(box.y + box.height / 2),
      inView: box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth,
      scrollY: Math.round(scrollY)
    } }
  }

  if (action === 'state') {
    if (!el) return { error: '需要有效的 ref，请先 snapshot' }
    const attributes: Record<string, string> = {}
    for (const attr of Array.from(el.attributes).slice(0, 40)) {
      if (/^(?:value|style|class|src|srcset|d)$/.test(attr.name)) continue
      attributes[attr.name] = clean(attr.value, 200)
    }
    return { data: {
      role: role(el), name: label(el), state: state(el), attributes,
      visible: visible(el), enabled: !el.matches(':disabled,[aria-disabled=true]'),
      editable: el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el.isContentEditable,
      checked: el instanceof HTMLInputElement && ['checkbox', 'radio'].includes(el.type) ? el.checked : undefined,
      options: el instanceof HTMLSelectElement
        ? Array.from(el.options).slice(0, 60).map(option => ({ label: clean(option.label), value: option.value, selected: option.selected, disabled: option.disabled }))
        : undefined
    } }
  }

  if (action === 'inspect') {
    if (!el) return { error: '需要有效的 ref，请先 snapshot' }
    const style = getComputedStyle(el)
    const box = el.getBoundingClientRect()
    return { data: {
      name: label(el), tag: el.localName, box: [box.x, box.y, box.width, box.height].map(Math.round),
      display: style.display, color: style.color, background: style.backgroundColor, fontSize: style.fontSize,
      options: el instanceof HTMLSelectElement ? Array.from(el.options).slice(0, 40).map(option => clean(option.label)) : undefined
    } }
  }

  if (action === 'styles') {
    if (!el) return { error: '需要有效的 ref，请先 snapshot' }
    const style = getComputedStyle(el)
    const properties = [
      'display', 'position', 'visibility', 'opacity', 'zIndex', 'color', 'backgroundColor',
      'fontSize', 'fontFamily', 'fontWeight', 'lineHeight', 'textAlign',
      'margin', 'padding', 'border', 'borderRadius', 'boxShadow', 'outline',
      'width', 'height', 'flexDirection', 'justifyContent', 'alignItems', 'gap',
      'gridTemplateColumns', 'overflow', 'transform', 'transition'
    ]
    const computed: Record<string, string> = {}
    for (const property of properties) computed[property] = style.getPropertyValue(
      property.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)
    )
    const matched: { selector: string; declarations: string }[] = []
    const pushRules = (rules: CSSRuleList) => {
      for (const rule of Array.from(rules)) {
        if (rule instanceof CSSStyleRule) {
          try {
            if (el.matches(rule.selectorText)) {
              const declarations = rule.style.cssText.split(';').map(item => item.trim()).filter(Boolean).slice(0, 14)
              if (declarations.length) matched.push({ selector: rule.selectorText.slice(0, 200), declarations: declarations.join('; ') })
            }
          } catch { /* 非法选择器（如 ::-webkit-*） */ }
        } else if ('cssRules' in rule) {
          try { pushRules((rule as CSSGroupingRule).cssRules) } catch { /* 跨域或受限规则 */ }
        }
        if (matched.length >= 40) return
      }
    }
    for (const sheet of Array.from(document.styleSheets)) {
      try { pushRules(sheet.cssRules) } catch { /* 跨域样式表 */ }
      if (matched.length >= 40) break
    }
    return { data: {
      name: label(el), tag: el.localName, computed,
      inline: el.getAttribute('style')?.slice(0, 2000) ?? '',
      matched: matched.slice(0, 40)
    } }
  }

  if (action === 'fillForm') {
    // value 是 JSON：[{ref, value}] 或 [{name, value}]，一次填完整张表单
    let entries: { ref?: string; name?: string; value: string }[]
    try {
      entries = JSON.parse(value)
    } catch {
      return { error: 'fillForm 的第二个参数应为 JSON 数组，例如 [{"ref":"abc-1","value":"张三"}]' }
    }
    if (!Array.isArray(entries) || !entries.length) return { error: 'fillForm 需要至少一项' }
    const results: { target: string; ok: boolean; detail: string }[] = []
    for (const entry of entries.slice(0, 40)) {
      const key = entry.ref || entry.name || ''
      let target: HTMLElement | null = entry.ref ? resolve(entry.ref) : null
      if (!target && entry.name) {
        const needle = entry.name.toLowerCase()
        const candidates = Array.from(document.querySelectorAll<HTMLElement>(
          'input:not([type=hidden]),select,textarea,[contenteditable=true]'))
        target = candidates.find(node => visible(node) && (
          (node.getAttribute('name') ?? '').toLowerCase() === needle ||
          (node.id ?? '').toLowerCase() === needle ||
          label(node).toLowerCase() === needle ||
          label(node).toLowerCase().includes(needle))) ?? null
      }
      if (!target) {
        results.push({ target: key, ok: false, detail: '找不到该字段' })
        continue
      }
      if (sensitive(target)) {
        results.push({ target: key, ok: false, detail: '敏感字段已跳过' })
        continue
      }
      const text = String(entry.value ?? '')
      try {
        if (target instanceof HTMLInputElement && ['checkbox', 'radio'].includes(target.type)) {
          const wanted = /^(?:true|1|yes|on|checked|勾选)$/i.test(text)
          if (target.checked !== wanted) target.click()
          results.push({ target: key, ok: target.checked === wanted, detail: wanted ? '已勾选' : '已取消勾选' })
        } else if (target instanceof HTMLSelectElement) {
          const match = Array.from(target.options).find(option =>
            !option.disabled && (clean(option.label) === text.trim() || option.value === text.trim()))
          if (!match) {
            results.push({ target: key, ok: false, detail: '选项不存在' })
          } else {
            target.selectedIndex = match.index
            target.dispatchEvent(new Event('input', { bubbles: true }))
            target.dispatchEvent(new Event('change', { bubbles: true }))
            results.push({ target: key, ok: true, detail: `已选「${clean(match.label)}」` })
          }
        } else if (target.isContentEditable) {
          target.focus()
          target.textContent = text
          target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }))
          results.push({ target: key, ok: true, detail: `已填 ${text.length} 字符` })
        } else if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
          if (target.readOnly) {
            results.push({ target: key, ok: false, detail: '字段只读' })
          } else {
            target.focus()
            const proto = target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
            setter ? setter.call(target, text) : (target.value = text)
            target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }))
            target.dispatchEvent(new Event('change', { bubbles: true }))
            results.push({ target: key, ok: target.value === text, detail: `已填 ${text.length} 字符` })
          }
        } else {
          results.push({ target: key, ok: false, detail: '该控件不支持填写' })
        }
        if (results.at(-1)?.ok) highlight(target)
      } catch (error) {
        results.push({ target: key, ok: false, detail: error instanceof Error ? error.message : '填写失败' })
      }
    }
    return { data: {
      filled: results.filter(item => item.ok).length,
      failed: results.filter(item => !item.ok).length,
      items: results
    } }
  }

  // ---- 交互 ----
  if (['click', 'dblclick', 'hover', 'focus', 'fill', 'select', 'check', 'uncheck', 'scrollIntoView'].includes(action)) {
    if (!el) return { error: '目标已变化，请重新 snapshot 或 elements，勿复用旧引用' }
    if (el.matches(':disabled,[aria-disabled=true]')) return { error: '该控件不可操作' }
    const name = label(el) || el.localName
    if (action === 'scrollIntoView') {
      el.scrollIntoView({ block: 'center', behavior: 'instant' })
      highlight(el)
      const box = el.getBoundingClientRect()
      return { data: { scrolled: true, centerX: Math.round(box.x + box.width / 2), centerY: Math.round(box.y + box.height / 2) } }
    }
    if (action === 'focus') {
      el.focus()
      highlight(el)
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.select()
      return { data: { focused: document.activeElement === el } }
    }
    if (action === 'hover') {
      const box = el.getBoundingClientRect()
      el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 }))
      el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 }))
      el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 }))
      const box2 = el.getBoundingClientRect()
      return { data: { hovered: true, centerX: Math.round(box2.x + box2.width / 2), centerY: Math.round(box2.y + box2.height / 2) } }
    }
    if (action === 'fill') {
      if (el instanceof HTMLInputElement && el.type === 'file') return { error: '文件输入请用 upload 命令' }
      // 与 chrome-devtools-mcp 的 fill 一致：勾选框、单选框、下拉框也接受 fill
      if (el instanceof HTMLInputElement && ['checkbox', 'radio'].includes(el.type)) {
        const wanted = /^(?:true|1|yes|on|checked|勾选)$/i.test(value.trim())
        if (el.checked !== wanted) el.click()
        return el.checked === wanted ? { data: { checked: wanted, name } }
          : { error: '页面未接受该状态，请重新 snapshot 核对' }
      }
      if (el instanceof HTMLSelectElement) {
        const wanted = value.trim()
        const options = Array.from(el.options)
        const matches = options.filter(option =>
          !option.disabled && (clean(option.label) === wanted || option.value === wanted))
        if (matches.length !== 1) {
          return { error: `选项不存在或名称重复（候选：${options.slice(0, 20).map(option => clean(option.label)).join(' / ')}）` }
        }
        el.selectedIndex = matches[0].index
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
        return { data: { selected: clean(matches[0].label), name } }
      }
      const field = el instanceof HTMLTextAreaElement ? el
        : el instanceof HTMLInputElement ? el
        : el.isContentEditable ? el : null
      if (!field) return { error: '该控件不是文本输入框' }
      if (el instanceof HTMLInputElement && el.readOnly) return { error: '字段只读' }
      if (el instanceof HTMLInputElement && el.maxLength >= 0 && value.length > el.maxLength) {
        return { error: `内容超过长度限制（${el.maxLength}）` }
      }
      el.focus()
      highlight(el)
      if (el.isContentEditable) {
        el.textContent = value
      } else {
        const input = el as HTMLInputElement
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
        // 走原生 setter，React 等框架的受控组件才会收到变更
        setter ? setter.call(input, value) : (input.value = value)
      }
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
      const current = el.isContentEditable ? el.textContent ?? '' : (el as HTMLInputElement).value
      return current === value ? { data: { filled: true, length: value.length } }
        : { data: { filled: true, notice: '页面改写了输入内容，当前值见 get' } }
    }
    if (action === 'select') {
      if (!(el instanceof HTMLSelectElement)) return { error: '该控件不是下拉框' }
      const wanted = value.trim()
      const options = Array.from(el.options)
      const matches = options.filter(option =>
        !option.disabled && (clean(option.label) === wanted || option.value === wanted))
      if (matches.length !== 1) {
        return { error: `选项不存在或名称重复（候选：${options.slice(0, 20).map(option => clean(option.label)).join(' / ')}）` }
      }
      el.selectedIndex = matches[0].index
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
      return { data: { selected: clean(matches[0].label), value: matches[0].value } }
    }
    if (action === 'check' || action === 'uncheck') {
      const want = action === 'check'
      const box = el instanceof HTMLInputElement ? el : el.querySelector<HTMLInputElement>('input[type=checkbox],input[type=radio]')
      if (!box) return { error: '该控件不是复选框或单选框' }
      const current = box.hasAttribute('aria-checked')
        ? box.getAttribute('aria-checked') === 'true' : box.checked
      if (current !== want) (el instanceof HTMLInputElement ? el : box).click()
      const after = box.hasAttribute('aria-checked')
        ? box.getAttribute('aria-checked') === 'true' : box.checked
      return after === want ? { data: { [action === 'check' ? 'checked' : 'unchecked']: true } }
        : { error: '页面未接受该状态，请重新 snapshot 核对' }
    }
    if (el instanceof HTMLAnchorElement && !['http:', 'https:', 'mailto:', 'tel:'].includes(el.protocol)) {
      return { error: `不支持该链接类型（${el.protocol}）` }
    }
    const before = { url: location.href, title: document.title }
    const box = el.getBoundingClientRect()
    if (action === 'click' || action === 'dblclick') {
      el.scrollIntoView({ block: 'center', behavior: 'instant' })
      const live = el.getBoundingClientRect()
      const hit = document.elementFromPoint(live.left + live.width / 2, live.top + live.height / 2)
      if (hit && !el.contains(hit) && !hit.contains(el)) {
        return { data: {
          covered: true, centerX: Math.round(live.x + live.width / 2), centerY: Math.round(live.y + live.height / 2),
          notice: '目标被其他元素遮挡，已返回坐标，可用 CDP 真实点击或改用其他 ref'
        } }
      }
      highlight(el)
      el.click()
      if (action === 'dblclick') {
        el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }))
      }
    }
    return { data: {
      clicked: action === 'click' || action === 'dblclick' ? true : undefined,
      target: name, before,
      centerX: Math.round(box.x + box.width / 2), centerY: Math.round(box.y + box.height / 2),
      urlChanged: location.href !== before.url,
      verify: '已发出操作，请重新 snapshot 核对页面变化'
    } }
  }

  return { error: '未知操作' }
}

export async function runPageCommand(wc: WebContents, command: Command, timeoutMs = 10_000): Promise<Reply> {
  // 包一层：把执行时所在文档的身份一起带回来。主进程用它确认命令确实落在
  // 任务绑定的那份文档上，而不是「校验时是旧文档、执行时已经换成新文档」。
  const code = `(() => {
    const visual = {};
    const reply = (${operate.toString()})(${JSON.stringify(command)}, visual);
    return { ...reply, ...visual, timeOrigin: performance.timeOrigin };
  })()`
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      wc.executeJavaScriptInIsolatedWorld(1002, [{ code }]) as Promise<Reply>,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error()), timeoutMs)
      })
    ])
  } catch {
    throw new Error('网页操作超时或页面已跳转，请核对页面状态，勿重复提交')
  } finally {
    clearTimeout(timer)
  }
}


