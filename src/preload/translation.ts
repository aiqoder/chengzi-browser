import { ipcRenderer } from 'electron'
import type { TranslationCommand } from '../shared/translation'
import { selectionTranslator } from './translation-selection'

const excluded = [
  'script', 'style', 'noscript', 'template', 'svg', 'math', 'iframe', 'canvas', 'pre', 'code', 'kbd', 'samp',
  'input', 'textarea', 'select', 'option', '[contenteditable]', '[role="textbox"]', '[translate="no"]',
  '.notranslate', '[hidden]', '[aria-hidden="true"]', '[data-chengzi-translation]'
].join(',')
const paragraphs = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,td,th,dt,dd,figcaption,summary,div'
const nested = paragraphs + ',' + excluded + ',br,ul,ol,table,section,article,button,nav,header,footer,form,main'

function eligible(parent: HTMLElement) {
  return !parent.isContentEditable && !parent.closest(excluded) && parent.checkVisibility({ visibilityProperty: true, opacityProperty: true })
}

function detectLanguage() {
  const declared = document.documentElement.lang.trim().toLowerCase().split(/[-_]/)[0]
  const root = document.querySelector('article,main') ?? document.body
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let sample = ''
  let node: Node | null
  while (sample.length < 2400 && (node = walker.nextNode())) {
    if (node.parentElement && node.nodeValue?.trim() && eligible(node.parentElement)) {
      sample += node.nodeValue.slice(0, 2400 - sample.length)
    }
  }
  const count = (regex: RegExp) => sample.match(regex)?.length ?? 0
  const letters = count(/\p{L}/gu)
  if (!letters) return ''
  if (letters < 4 && declared) return declared
  if (count(/[ぁ-ヿ]/g) > letters * .06) return 'ja'
  if (count(/[가-힣]/g) > letters * .2) return 'ko'
  if (count(/\p{Script=Han}/gu) > letters * .3) return declared === 'ja' ? 'ja' : 'zh'
  if (count(/\p{Script=Latin}/gu) > letters * .7) {
    return !declared || ['zh', 'ko', 'ja', 'ru'].includes(declared) ? 'en' : declared
  }
  if (count(/\p{Script=Cyrillic}/gu) > letters * .5) return declared || 'ru'
  return declared
}

// 留出 URL 编码空间，优先在句末或词边界切分，避免截断代理对。
function split(text: string) {
  const parts: string[] = []
  while (text.length > 720) {
    const end = text.slice(0, 720).search(/[。！？.!?\s][^。！？.!?\s]*$/u) + 1
    const size = end >= 350 ? end : /[\uD800-\uDBFF]/.test(text[719]) ? 719 : 720
    parts.push(text.slice(0, size))
    text = text.slice(size)
  }
  if (text) parts.push(text)
  return parts
}

type Segment = { node: Text | HTMLElement; source: string; parts: string[] }
type Rendered = { source: string; value: string; extra?: HTMLElement }

function isParagraph(block: HTMLElement) {
  if (block.querySelector(nested)) return false
  if (block.tagName === 'DIV' && getComputedStyle(block).display !== 'block') return false
  // 不把 CSS 隐藏的子节点拼进待译段落。
  return [...block.querySelectorAll('*')].every(child =>
    child.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
}

export function installTranslation() {
  let command: TranslationCommand | undefined
  let timer: number | undefined
  let running = false
  let dirty = false
  let language = ''
  const rendered = new Map<Text | HTMLElement, Rendered>()
  const cache = new Map<string, string>()
  const selection = selectionTranslator(async text => {
    if (text.length > 4000) throw new Error('选中文本过长，请分段选择（最多 4000 字符）')
    return (await request(split(text), true)).join('')
  })

  async function request(texts: string[], selected = false): Promise<string[]> {
    const reply = await ipcRenderer.invoke('translation:request', command?.token, selected, texts)
    if (reply.error) throw new Error(reply.error)
    return reply.results
  }

  function restore() {
    for (const [node, row] of rendered) {
      if (row.extra) row.extra.remove()
      else if (node instanceof Text && node.data === row.value) node.data = row.source
    }
    rendered.clear()
  }

  function collect(bilingual: boolean) {
    for (const [node, row] of rendered) {
      const expected = row.extra ? row.source + (row.extra.parentNode === node ? row.value : '') : row.value
      if (!node.isConnected || node.textContent !== expected || (row.extra && !row.extra.isConnected)) {
        row.extra?.remove()
        rendered.delete(node)
      }
    }
    const list: Segment[] = []
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    const blocks = new Map<HTMLElement, boolean>()
    let current: Node | null
    while ((current = walker.nextNode())) {
      const text = current as Text
      const parent = text.parentElement
      if (!parent || rendered.has(text) || !/\p{L}/u.test(text.data) || !eligible(parent)) continue
      // 双语段落合并行内链接和强调文字。仅看译文时保留原节点及交互。
      const block = bilingual && parent.closest<HTMLElement>(paragraphs)
      let node: Text | HTMLElement = text
      if (block) {
        if (rendered.has(block) || blocks.get(block)) continue
        if (!blocks.has(block)) blocks.set(block, isParagraph(block))
        if (blocks.get(block)) node = block
      }
      const source = node.textContent
      const value = source.trim().replace(/\s+/g, ' ')
      if (!value || /^(?:https?:\/\/|www\.)\S+$/i.test(value)) continue
      list.push({ node, source, parts: split(value) })
    }
    return list
  }

  function render({ node, source, parts }: Segment, config: TranslationCommand) {
    if (!node.isConnected || node.textContent !== source || !node.parentElement) return
    const value = parts.map(part => cache.get(part)).join('').trim()
    if (config.mode === 'bilingual') {
      if (value === source.trim()) {
        rendered.set(node, { source, value: source })
        return
      }
      const extra = document.createElement('span')
      extra.dataset.chengziTranslation = ''
      extra.translate = false
      extra.lang = config.target
      extra.textContent = value
      extra.style.cssText = 'all:unset;display:block;font:inherit;color:inherit;line-height:inherit'
      if (node instanceof HTMLElement) node.append(extra)
      else node.after(extra)
      rendered.set(node, { source, value, extra })
    } else if (node instanceof Text) {
      const translated = source.replace(/\S[\s\S]*\S|\S/u, () => value)
      rendered.set(node, { source, value: translated })
      node.data = translated
    }
  }

  async function scan() {
    const config = command
    if (!config || running || document.hidden || !document.body) return
    dirty = false
    if (config.mode === 'original') {
      const next = detectLanguage()
      if (next && next !== language) ipcRenderer.send('translation:language', config.token, next)
      language = next
      return
    }
    running = true
    try {
      const segments = collect(config.mode === 'bilingual')
      if (segments.length) ipcRenderer.send('translation:status', config.token, true)
      const queue = [...new Set(segments.flatMap(row => row.parts).filter(part => !cache.has(part)))]
      let index = 0
      let cursor = 0
      do {
        if (document.hidden) {
          dirty = true
          return
        }
        const batch: string[] = []
        let length = 0
        while (cursor < queue.length && batch.length < 24 && length + queue[cursor].length <= 4000) {
          const part = queue[cursor++]
          length += part.length
          batch.push(part)
        }
        if (batch.length) {
          const results = await request(batch)
          if (config !== command) return
          batch.forEach((part, i) => cache.set(part, results[i]))
        }
        while (index < segments.length && segments[index].parts.every(part => cache.has(part))) {
          render(segments[index++], config)
        }
      } while (cursor < queue.length)
      ipcRenderer.send('translation:status', config.token, false)
    } catch (error) {
      if (config !== command) return
      observer.disconnect()
      dirty = false
      ipcRenderer.send('translation:status', config.token, false, (error as Error).message)
    } finally {
      if (config === command) {
        running = false
        if (dirty) schedule()
      }
    }
  }

  function schedule() {
    dirty = true
    if (running || timer !== undefined || !document?.body || document.hidden) return
    timer = window.setTimeout(() => {
      timer = undefined
      void scan()
    }, command?.mode === 'original' ? 650 : 300)
  }

  const observer = new MutationObserver(records => {
    if (records.some(record => {
      if (record.type === 'characterData') return rendered.get(record.target as Text)?.value !== record.target.textContent
      return [...record.addedNodes, ...record.removedNodes].some(node =>
        !(node instanceof HTMLElement && node.hasAttribute('data-chengzi-translation')))
    })) schedule()
  })
  window.addEventListener('pagehide', event => {
    if (!event.isTrusted) return
    command = undefined
    observer.disconnect()
    clearTimeout(timer)
    selection.configure(false)
  })
  document.addEventListener('visibilitychange', () => { if (!document.hidden && dirty) schedule() })
  ipcRenderer.on('translation:command', (_, next: TranslationCommand) => {
    if (next.mode === 'original' || command?.target !== next.target) cache.clear()
    command = next
    observer.disconnect()
    clearTimeout(timer)
    timer = undefined
    running = false
    language = ''
    selection.configure(next.selection)
    restore()
    if (!document.body) return
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })
    dirty = true
    void scan()
  })
  ipcRenderer.on('translation:selection', (_, token, text, x, y) => {
    if (token === command?.token) selection.show(text, x, y, true)
  })
}
