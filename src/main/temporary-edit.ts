import { z } from 'zod'
import type { WebContents } from 'electron'
import type { EditSelection } from '../shared/local-edit'
import type { Browser } from './browser'
import { runInPicker, type PickerWorld } from './block-picker'

export const temporaryEditHelp = '用 region 指定本轮的区域编号，多选时必填。每次操作一个区域。只读查看时省略 text、style 和 remove。path 留空表示区域本身，子元素按 children 从 1 编号，如 2.1 表示第二个子元素的第一个子元素。text 替换直接文案，style 填 CSS 声明，如 color: red; font-size: 24px。返回计算样式、尺寸、可见性和可用的局部截图。remove 为 true 时仅临时移除整个指定区域，不能同时传 path、text 或 style，返回 removed。'
export const temporaryEditInput = z.object({
  region: z.number().int().positive().optional(),
  remove: z.boolean().optional(),
  path: z.string().max(80).regex(/^(?:[1-9]\d*(?:\.[1-9]\d*)*)?$/).optional(),
  text: z.string().max(4000).optional(),
  style: z.string().trim().min(1).max(2000).optional()
})
type Patch = z.infer<typeof temporaryEditInput>

// 在选择区块时的隔离世界内执行。模型只提供数据，不执行脚本、插入 HTML 或加载外部资源。
async function editSelected(url: string, id: string, patch: Patch) {
  const selection = (window as PickerWorld).selectedRegions
  const root = selection?.get(id)?.deref()
  if (!root || !document.body?.contains(root) || location.href !== url) {
    return { error: '区域 ' + patch.region + ' 已变化或已移除，请重新选择' }
  }
  let el = root
  if (patch.path) {
    for (const part of patch.path.split('.')) {
      el = el.children[Number(part) - 1]
      if (!el) return { error: '找不到该子元素，请检查 path' }
    }
  }
  if (!(el instanceof HTMLElement || el instanceof SVGElement) || !document.body.contains(el) ||
      el.closest('script,style,noscript,template,iframe,object,embed,input,textarea,select,option,[contenteditable],[role=textbox]')) {
    return { error: '该元素不支持临时编辑' }
  }

  if (patch.remove) {
    if (root === document.body || patch.path || patch.text !== undefined || patch.style !== undefined) {
      return { error: '只能单独移除所选区域，不能移除整个页面' }
    }
    root.remove()
    if (root.isConnected) return { error: '网页已恢复该区域，未能移除' }
    return { region: patch.region, removed: true }
  }

  // 使用单条属性赋值，拒绝 URL、变量、转义和自定义属性。
  const styles: [string, string][] = []
  if (patch.style) {
    for (const declaration of patch.style.split(';')) {
      if (!declaration.trim()) continue
      const colon = declaration.indexOf(':')
      const name = declaration.slice(0, colon).trim().toLowerCase()
      const value = declaration.slice(colon + 1).trim().replace(/\s*!important$/i, '')
      if (colon < 1 || !/^(?:-webkit-)?[a-z][a-z-]*$/.test(name) || /[\\{}]|\/\*|(?:url|src|image|image-set|var|attr|paint|element)\s*\(/i.test(value) ||
          !CSS.supports(name, value)) return { error: '无效或不支持的样式：' + name.slice(0, 60) }
      styles.push([name, value])
    }
    if (!styles.length) return { error: '请提供有效的 CSS 声明' }
  }
  const directText = () => Array.from(el.childNodes).filter((node): node is Text => node.nodeType === Node.TEXT_NODE && !!node.textContent?.trim())
  if (patch.text !== undefined) {
    const texts = directText()
    if (texts.length > 1 || (!texts.length && el.childElementCount)) return { error: '请用 path 指定包含目标文案的子元素' }
    if (texts.length) texts[0].data = patch.text
    else el.appendChild(document.createTextNode(patch.text))
  }
  for (const [name, value] of styles) el.style.setProperty(name, value, 'important')
  // 等待常见的 CSS 过渡和下一帧绘制。离屏标签可能暂停动画帧，不能一直等。
  if (styles.length || patch.text !== undefined) {
    await new Promise<void>(resolve => {
      const timer = setTimeout(resolve, 500)
      const transitions = el.getAnimations().filter(a => a instanceof CSSTransition)
      Promise.allSettled(transitions.map(a => a.finished)).then(() => {
        requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve() }))
      })
    })
    if (location.href !== url || (window as PickerWorld).selectedRegions !== selection ||
        !document.body?.contains(root) || !root.contains(el)) return { error: '选中区块已变化，请重新选择区块' }
  }
  const visible = !el.closest('[hidden],[aria-hidden=true]') && el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
  const computed = getComputedStyle(el)
  const rect = el.getBoundingClientRect()
  const properties = new Set(['display', 'color', 'background-color', 'font-size', 'font-weight', 'line-height',
    'font-family', 'letter-spacing', 'text-align', 'padding', 'margin', 'border', 'border-radius',
    'box-shadow', 'gap', 'flex-direction', 'align-items', 'justify-content', 'grid-template-columns',
    ...styles.map(([name]) => name)])
  return {
    region: patch.region,
    tag: el.localName,
    visible, width: Math.round(rect.width), height: Math.round(rect.height),
    inViewport: rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 && rect.left < innerWidth && rect.top < innerHeight,
    text: visible ? directText().slice(0, 20).map(n => n.substringData(0, 400)).join(' ').trim().slice(0, 400) : '',
    children: Array.from(el.children).slice(0, 20).map(child => child.localName.slice(0, 80)),
    styles: Object.fromEntries(Array.from(properties, name => [name, computed.getPropertyValue(name).slice(0, 200)]))
  }
}

// 截图范围只由原选区决定，模型不能指定坐标。避免截入重叠的表单或嵌入页面。
function previewRect(url: string, id: string, zoom: number) {
  const root = (window as PickerWorld).selectedRegions?.get(id)?.deref()
  if (!root || location.href !== url || !document.body?.contains(root) ||
      !root.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
      root.closest('[hidden],[aria-hidden=true]') || window.visualViewport?.scale !== 1) return
  const rect = root.getBoundingClientRect()
  const left = Math.max(0, rect.left), top = Math.max(0, rect.top)
  const right = Math.min(innerWidth, rect.right), bottom = Math.min(innerHeight, rect.bottom)
  // capturePage 使用设备无关像素，向内取整以免带入相邻内容。
  const x = Math.ceil(left * zoom), y = Math.ceil(top * zoom)
  const width = Math.floor(right * zoom) - x, height = Math.floor(bottom * zoom) - y
  if (width <= 0 || height <= 0) return
  for (const node of document.querySelectorAll('input,textarea,select,[contenteditable],[role=textbox],iframe,object,embed')) {
    const r = node.getBoundingClientRect()
    if (r.width && r.height && r.right > left && r.bottom > top && r.left < right && r.top < bottom) return
  }
  return { x, y, width, height }
}

async function captureSelection(wc: WebContents, url: string, id: string, signal: AbortSignal) {
  const zoom = wc.getZoomFactor()
  const code = `(${previewRect.toString()})(${JSON.stringify(url)}, ${JSON.stringify(id)}, ${zoom})`
  const rect = await runInPicker(wc, code) as ReturnType<typeof previewRect>
  if (!rect || signal.aborted) return
  const frame = await wc.capturePage(rect, { stayHidden: true })
  if (frame.isEmpty() || signal.aborted || wc.getZoomFactor() !== zoom) return
  const after = await runInPicker(wc, code) as ReturnType<typeof previewRect>
  if (!after || rect.x !== after.x || rect.y !== after.y || rect.width !== after.width || rect.height !== after.height) return
  const { width, height } = frame.getSize()
  const image = Math.max(width, height) <= 1024 ? frame : frame.resize(width >= height ? { width: 1024 } : { height: 1024 })
  const jpeg = image.toJPEG(85)
  if (jpeg.length) return { type: 'image' as const, mimeType: 'image/jpeg', data: jpeg.toString('base64') }
}

export function createTemporaryEdit(browser: Browser, block: EditSelection, signal: AbortSignal, report: (step: string) => void, vision = false) {
  const { tabId, url, documentId, regions } = block
  return async (input: unknown) => {
    signal.throwIfAborted()
    const patch = temporaryEditInput.parse(input)
    if (patch.region === undefined && regions.length === 1) patch.region = regions[0].number
    if (patch.region === undefined) throw new Error('多选时请用 region 指定区域编号')
    const region = regions.find(r => r.number === patch.region)
    if (!region) throw new Error('未选择区域 ' + patch.region)
    const { selectionId } = region
    const writing = patch.text !== undefined || patch.style !== undefined
    const { wc, ready, doc, url: current } = browser.agentTarget(tabId)
    if (!selectionId || !wc || !ready || doc !== documentId || current !== url) throw new Error('编辑页面已变化，请重新选择区块')
    const code = `(${editSelected.toString()})(${JSON.stringify(url)}, ${JSON.stringify(selectionId)}, ${JSON.stringify(patch)})`
    let timer: NodeJS.Timeout | undefined
    try {
      const result = await Promise.race([
        runInPicker(wc, code) as ReturnType<typeof editSelected>,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('临时编辑超时，请核对页面状态')), 10_000)
        })
      ])
      signal.throwIfAborted()
      if ('error' in result) throw new Error(result.error)
      report((patch.remove ? '临时移除' : writing ? '临时修改' : '查看') + '区域 ' + region.number)
      clearTimeout(timer)
      // 获取不到合成帧时仍保留已成功的编辑结果。
      const image = vision && !patch.remove ? await Promise.race([
        captureSelection(wc, url, selectionId, signal).catch(() => undefined),
        new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 1500) })
      ]) : undefined
      signal.throwIfAborted()
      const target = browser.agentTarget(tabId)
      if (target.wc !== wc || target.doc !== documentId || target.url !== url || !target.ready) throw new Error('编辑页面已变化，请重新选择区块')
      if (image) report('查看区域 ' + region.number + ' 的渲染截图')
      return { ...result, image }
    } finally {
      clearTimeout(timer)
    }
  }
}
