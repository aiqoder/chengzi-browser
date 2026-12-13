import type { WebContents } from 'electron'
import type { Page } from '../shared/types'

// Runs in a separate JS world. Keep this function self-contained; the site
// cannot replace the DOM prototypes used here or supply any executable code.
function visiblePage(expected: string): Page | null {
  if (location.href !== expected || !document.body) return null
  const textLimit = 32_000
  const selectionLimit = 8_000
  const selection = window.getSelection()
  const selected = selection && !selection.isCollapsed && selection.rangeCount
    ? selection.getRangeAt(0) : null
  const layout = document.createRange()
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  const exclude = [
    'input', 'textarea', 'select', 'option', 'datalist', 'script', 'style', 'noscript',
    'template', 'iframe', 'object', '[hidden]', '[aria-hidden="true"]', '[contenteditable]',
    '[role="textbox"]', '[role="searchbox"]', '[role="combobox"]', '[role="spinbutton"]'
  ].join(',')
  let text = ''
  let excerpt = ''
  let previous: Element | null = null
  // A selection can be much further down the document than the body limit.
  // Never use Selection.toString(): it can contain text from excluded fields.
  for (let i = 0; i < 50_000; i++) {
    if (text.length >= textLimit && (!selected || excerpt.length >= selectionLimit)) break
    const node = walker.nextNode() as Text | null
    if (!node) break
    const inSelection = selected && excerpt.length < selectionLimit && selected.intersectsNode(node)
    if (text.length >= textLimit && !inSelection) continue
    const parent = node.parentElement
    if (!parent || parent.isContentEditable || parent.closest(exclude)) continue
    if (!parent.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
    layout.selectNodeContents(node)
    const box = layout.getBoundingClientRect()
    if (!box.width || !box.height) continue
    const block = parent.closest('p,li,h1,h2,h3,h4,h5,h6,pre,div,section,article,blockquote,td,th,tr')
    const separator = !text || previous === block ? '' : '\n'
    previous = block
    if (text.length < textLimit) {
      text += separator + node.substringData(0, textLimit - text.length)
    }
    if (selected && inSelection) {
      const start = selected.startContainer === node ? selected.startOffset : 0
      const end = selected.endContainer === node ? selected.endOffset : node.length
      excerpt += (excerpt ? separator : '') + node.substringData(start, Math.min(end - start, selectionLimit - excerpt.length))
    }
  }
  return {
    title: document.title.slice(0, 512),
    url: location.href,
    text: text.slice(0, textLimit).trim(),
    selection: excerpt.slice(0, selectionLimit).trim()
  }
}

export async function readPage(wc: WebContents, expected: string): Promise<Page> {
  const code = `(${visiblePage.toString()})(${JSON.stringify(expected)})`
  let timer: NodeJS.Timeout | undefined
  try {
    const page: Page | null = await Promise.race([
      wc.executeJavaScriptInIsolatedWorld(1001, [{ code }]),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('读取网页超时，请稍后重试')), 8000)
      })
    ])
    if (!page || page.url !== expected) throw new Error('页面已变化，请在目标网页重新提问')
    return page
  } finally {
    clearTimeout(timer)
  }
}
