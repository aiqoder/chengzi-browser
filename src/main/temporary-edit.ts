import { z } from 'zod'
import type { EditBlock } from '../shared/local-edit'
import type { Browser } from './browser'
import { runInPicker, type PickerWorld } from './block-picker'

export const temporaryEditHelp = '临时修改选中区块。path 留空表示选区本身，子元素按 children 从 1 编号，如 2.1 表示第二个子元素的第一个子元素。text 替换该元素的直接文案，style 填 CSS 声明，如 color: red; font-size: 24px。省略 text 和 style 可查看元素。'
export const temporaryEditInput = z.object({
  path: z.string().max(80).regex(/^(?:[1-9]\d*(?:\.[1-9]\d*)*)?$/).optional(),
  text: z.string().max(4000).optional(),
  style: z.string().trim().min(1).max(2000).optional()
})
type Patch = z.infer<typeof temporaryEditInput>

// 在选择区块时的隔离世界内执行。模型只提供数据，不执行脚本、插入 HTML 或加载外部资源。
function editSelected(url: string, id: string, patch: Patch) {
  const selection = (window as PickerWorld).selectedBlock
  const root = selection?.id === id && selection.element.deref()
  if (!root || !root.isConnected || root.ownerDocument !== document || location.href !== url) {
    return { error: '选中区块已变化，请重新选择区块' }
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
  const texts = Array.from(el.childNodes).filter((node): node is Text => node.nodeType === Node.TEXT_NODE && !!node.textContent?.trim())
  if (patch.text !== undefined) {
    if (texts.length > 1 || (!texts.length && el.childElementCount)) return { error: '请用 path 指定包含目标文案的子元素' }
    if (texts.length) texts[0].data = patch.text
    else texts.push(el.appendChild(document.createTextNode(patch.text)))
  }
  for (const [name, value] of styles) el.style.setProperty(name, value, 'important')
  const visible = !el.closest('[hidden],[aria-hidden=true]') && el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
  const computed = getComputedStyle(el)
  return {
    tag: el.localName,
    text: visible ? texts.slice(0, 20).map(n => n.substringData(0, 400)).join(' ').trim().slice(0, 400) : '',
    children: Array.from(el.children).slice(0, 20).map(child => child.localName.slice(0, 80)),
    styles: Object.fromEntries(styles.map(([name]) => [name, computed.getPropertyValue(name).slice(0, 200)]))
  }
}

export function createTemporaryEdit(browser: Browser, block: EditBlock, signal: AbortSignal, report: (step: string) => void) {
  const { tabId, url, documentId, selectionId } = block
  return async (input: unknown) => {
    signal.throwIfAborted()
    const patch = temporaryEditInput.parse(input)
    const { wc, ready, doc, url: current } = browser.agentTarget(tabId)
    if (!selectionId || !wc || !ready || doc !== documentId || current !== url) throw new Error('编辑页面已变化，请重新选择区块')
    const code = `(${editSelected.toString()})(${JSON.stringify(url)}, ${JSON.stringify(selectionId)}, ${JSON.stringify(patch)})`
    let timer: NodeJS.Timeout | undefined
    try {
      const result = await Promise.race([
        runInPicker(wc, code) as Promise<ReturnType<typeof editSelected>>,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('临时编辑超时，请核对页面状态')), 10_000)
        })
      ])
      signal.throwIfAborted()
      if (result.error) throw new Error(result.error)
      report(patch.text !== undefined || patch.style ? '临时修改网页区块' : '查看选中区块')
      return result
    } finally {
      clearTimeout(timer)
    }
  }
}
