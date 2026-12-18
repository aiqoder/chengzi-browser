import type { WebContents } from 'electron'
import type { EditRegion, RegionId } from '../shared/local-edit'

export type PickerWorld = Window & {
  cancelPicker?: () => void
  selectedRegions?: Map<string, WeakRef<Element>>
}

export function runInPicker(wc: WebContents, code: string) {
  return wc.executeJavaScriptInIsolatedWorld(1003, [{ code }])
}

// 序列化到独立 JS 世界。遮罩拦截真实点击，不给页面暴露 IPC 或文件能力。
function installPicker(url: string, temporary: boolean, existing: RegionId[], ids: string[]): Promise<EditRegion[] | null> | null {
  if (location.href !== url || !document.body) return null
  const world = window as PickerWorld
  world.cancelPicker?.()
  // 在确认时才替换原有绑定，取消连选不会破坏聊天框里的草稿。
  const selected = new Map<string, WeakRef<Element>>()
  const additions: EditRegion[] = []
  let nextNumber = 1
  const cover = document.createElement('div')
  cover.popover = 'manual'
  cover.tabIndex = -1
  cover.style.cssText = 'all:initial;position:fixed;inset:0;display:block;cursor:crosshair;pointer-events:auto'
  const shadow = cover.attachShadow({ mode: 'closed' })
  const outline = document.createElement('div')
  outline.style.cssText = 'position:fixed;outline:2px solid #287bda;background:#287bda24;border-radius:3px;pointer-events:none'
  const markers = new Map<Element, HTMLElement>()
  function mark(el: Element, number: number) {
    const box = outline.cloneNode() as HTMLElement
    box.hidden = false
    box.style.outlineColor = '#ed6b20'
    box.style.background = '#ff863324'
    const badge = document.createElement('span')
    badge.style.cssText = 'position:absolute;top:0;left:0;background:#bc4900;color:white;padding:1px 5px;border-radius:3px;font:600 12px/18px system-ui'
    badge.textContent = String(number)
    box.append(badge)
    markers.set(el, box)
    shadow.append(box)
    draw(box, el)
  }
  function draw(box: HTMLElement, el: Element) {
    const rect = el.getBoundingClientRect()
    Object.assign(box.style, { left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px' })
  }
  for (const { selectionId, number } of existing) {
    const element = world.selectedRegions?.get(selectionId)?.deref()
    if (!element?.isConnected || element.ownerDocument !== document) throw new Error('区域 ' + number + ' 已变化，请移除后重新选择')
    selected.set(selectionId, new WeakRef(element))
    nextNumber = Math.max(nextNumber, number + 1)
    mark(element, number)
  }
  const hint = document.createElement('div')
  hint.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);max-width:94vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:#252525;color:white;padding:7px 12px;border-radius:8px;font:13px/1.5 system-ui;box-shadow:0 2px 8px #0003;pointer-events:none'
  const instruction = () => (temporary ? '刷新后恢复 · ' : '') + (additions.length ? '已选 ' + selected.size + ' 个 · Enter 完成' : '单击选定') +
    ' · Shift + 单击连选 · ↑ ↓ 切换层级 · Esc 取消'
  hint.textContent = instruction()
  shadow.append(outline, hint)
  document.documentElement.append(cover)
  try {
    cover.showPopover()
    cover.focus({ preventScroll: true })
  } catch {
    cover.remove()
    return null
  }

  const clean = (s: string, n: number) => s.slice(0, n * 2).replace(/[\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim().slice(0, n)
  function describe(el: Element) {
    const name = el.localName
    if (el.id && el.id.length <= 80) return name + '#' + CSS.escape(el.id)
    const testId = el.getAttribute('data-testid')
    if (testId && testId.length <= 80) return name + '[data-testid="' + CSS.escape(testId) + '"]'
    return name + Array.from(el.classList).filter(c => c.length <= 48).slice(0, 3).map(c => '.' + CSS.escape(c)).join('')
  }
  function collect(el: Element, selectionId: string, number: number): EditRegion {
    const parts: string[] = []
    let source = ''
    for (let node: Element | null = el; node && parts.length < 8; node = node.parentElement) {
      if (!temporary) source ||= node.getAttribute('data-v-inspector') || node.getAttribute('data-source-location') ||
        node.getAttribute('data-inspector-relative-path') || node.getAttribute('data-component-file') || ''
      let part = describe(node)
      if (!node.id && node !== document.body && node.parentElement && node.parentElement.childElementCount > 1) {
        const index = Array.prototype.indexOf.call(node.parentElement.children, node)
        part += ':nth-child(' + (index + 1) + ')'
      }
      parts.unshift(part)
      if (node.id || node === document.body) break
    }
    while (parts.length > 1 && parts.join(' > ').length > 1000) parts.shift()
    // 只摘取可见文案，不序列化 HTML、表单值、可编辑内容或任意 data 属性。
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let text = ''
    for (let i = 0; i < 500 && text.length < 400; i++) {
      const node = walker.nextNode()
      if (!node) break
      const parent = node.parentElement
      if (!parent || parent.closest('script,style,template,noscript,textarea,input,select,[contenteditable],[role=textbox],[hidden],[aria-hidden=true]')) continue
      if (parent.checkVisibility({ opacityProperty: true, visibilityProperty: true })) text += ' ' + clean(node.nodeValue || '', 400)
    }
    const children: string[] = []
    for (let child = el.firstElementChild; child && children.length < 10; child = child.nextElementSibling) {
      children.push(clean(describe(child), 120))
    }
    return { number, selectionId, selector: parts.join(' > ').slice(0, 1000), text: clean(text, 400), source: clean(source, 300), children }
  }

  return new Promise(resolve => {
    const events = new AbortController()
    const options = { capture: true, signal: events.signal }
    let x = -1, y = -1, depth = 0
    function finish(result: EditRegion[] | null) {
      if (result) {
        // 同页再次选区后，先前提问仍可重发。旧绑定不参与本次编号和数量计算。
        if (temporary && world.selectedRegions) {
          for (const [id, ref] of world.selectedRegions) {
            const element = ref.deref()
            if (element && document.body?.contains(element)) selected.set(id, ref)
          }
        }
        world.selectedRegions = selected
      }
      events.abort()
      cover.remove()
      delete world.cancelPicker
      resolve(result)
    }
    world.cancelPicker = () => finish(null)
    function highlight() {
      for (const [node, marker] of markers) draw(marker, node)
      let el = document.elementsFromPoint(x, y).find(node => node !== cover && node !== document.documentElement)
      if (!el) {
        outline.hidden = true
        hint.textContent = instruction()
        return
      }
      let level = 0
      while (level < depth && el.parentElement && el.parentElement !== document.documentElement) {
        el = el.parentElement
        level++
      }
      depth = level
      outline.hidden = false
      draw(outline, el)
      hint.style.top = y < 60 ? 'auto' : '12px'
      hint.style.bottom = y < 60 ? '12px' : 'auto'
      hint.textContent = instruction() + '  ·  ' + clean(describe(el), 44)
      return el
    }
    function point(event: MouseEvent) {
      if (x !== event.clientX || y !== event.clientY) depth = 0
      x = event.clientX
      y = event.clientY
      return highlight()
    }
    const block = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation() }
    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'contextmenu', 'auxclick']) {
      window.addEventListener(type, block, options)
    }
    window.addEventListener('mousemove', point, options)
    window.addEventListener('scroll', highlight, options)
    window.addEventListener('resize', highlight, options)
    window.addEventListener('click', event => {
      block(event)
      if (!event.isTrusted || event.button !== 0) return
      const el = point(event)
      if (!el) return
      if (markers.has(el)) {
        hint.textContent = '该区域已选中 · 请选择其他区域' + (additions.length ? ' · Enter 完成' : '')
        return
      }
      const selectionId = ids[additions.length]
      const region = collect(el, selectionId, nextNumber++)
      selected.set(selectionId, new WeakRef(el))
      additions.push(region)
      if (!event.shiftKey || additions.length === ids.length) return finish(additions)
      mark(el, region.number)
      outline.hidden = true
      hint.textContent = instruction()
    }, options)
    window.addEventListener('keydown', event => {
      if (event.key === 'Enter' && additions.length) { block(event); finish(additions) }
      if (event.key === 'Escape') { block(event); finish(null) }
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        block(event)
        depth = Math.max(0, depth + (event.key === 'ArrowUp' ? 1 : -1))
        highlight()
      }
    }, options)
    window.addEventListener('pagehide', world.cancelPicker, options)
  })
}

export async function pickBlock(wc: WebContents, url: string, signal: AbortSignal, temporary: boolean, existing: RegionId[], ids: string[]): Promise<EditRegion[] | null> {
  // 跨文档导航或销毁视图后，旧 JS 世界的 Promise 可能永远没有结果。
  const cancelled = new Promise<null>(resolve => signal.addEventListener('abort', () => {
    resolve(null)
    if (!wc.isDestroyed()) void runInPicker(wc, 'window.cancelPicker?.()').catch(() => {})
  }, { once: true }))
  wc.focus()
  const args = [url, temporary, existing, ids].map(arg => JSON.stringify(arg)).join(',')
  const code = `(${installPicker.toString()})(${args})`
  return Promise.race([runInPicker(wc, code) as Promise<EditRegion[] | null>, cancelled])
}
