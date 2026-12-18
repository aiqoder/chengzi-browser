import MarkdownIt from 'markdown-it'
import { COPY_ICON_SVG } from '../components/icons/markup'

const renderer = new MarkdownIt({ html: false, breaks: true, linkify: false })
renderer.disable('image')
const web = /^https?:\/\//i
const absolute = /^(?:\/(?!\/)|(?:~|[a-z]:)[\\/])/i
const relativeFile = /^\S+\.(?:pdf|docx?|xlsx?|pptx?|csv|tsv|md|txt|json|xml|html?|png|jpe?g|gif|webp|svg|mp4|mov|webm|mp3|wav|m4a|zip|rar|7z|gz|tar|log|js|ts|py|vue|css)$/i

function localFilePath(value: string, link = false) {
  if (!value || value.length > 4096 || /[\x00-\x1f<>"|?*]/.test(value) ||
      /^[\\/]{2}/.test(value) || value.split(/[/\\]/).includes('..')) return
  if (/^file:\/\/\//i.test(value)) return value
  if (value.replace(/^[a-z]:[/\\]/i, '').includes(':')) return
  if (link && /\.[a-z0-9]{1,12}$/i.test(value)) return value
  if (/\s-{1,2}\w/.test(value)) return
  if (absolute.test(value) || relativeFile.test(value)) return value
}

function linkPath(href: string) {
  if (/^file:\/\/\//i.test(href)) return localFilePath(href)
  try { return localFilePath(decodeURIComponent(href), true) } catch { return }
}

renderer.validateLink = href => web.test(href) || !!linkPath(href)
const rules = renderer.renderer.rules
const escape = renderer.utils.escapeHtml

function fileButton(path: string) {
  return `<button type="button" data-reveal="${escape(path)}" title="在文件夹中显示&#10;${escape(path)}">`
}

// Only decorate prose and standalone inline paths. Leave links, commands and fenced code intact.
const inlineCode = rules.code_inline!
rules.code_inline = (tokens, index, options, env = {}, self) => {
  const html = inlineCode(tokens, index, options, env, self)
  const path = !env.link && localFilePath(tokens[index].content)
  return path ? fileButton(path) + html + '</button>' : html
}
const plainPath = /(?:^|(?<=[\s：:，、（(“]))(?:file:\/\/\/|[a-z]:[\\/])?[^\s，。；、！？()（）“”"<>：:]+\.[a-z0-9]{1,12}(?=$|[\s，。；、！？)）”.,;])/gi
rules.text = (tokens, index, options, env = {}) => {
  const text = tokens[index].content
  if (env.link) return escape(text)
  let html = ''
  let start = 0
  for (const match of text.matchAll(plainPath)) {
    const path = localFilePath(match[0])
    if (!path || (!/[/\\]/.test(path) && /\.(?:js|ts|py|vue|css)$/i.test(path))) continue
    html += escape(text.slice(start, match.index)) + fileButton(path) + escape(path) + '</button>'
    start = match.index + path.length
  }
  return html + escape(text.slice(start))
}
rules.link_close = (tokens, index, options, env = {}) => {
  const tag = env.link
  env.link = undefined
  return tag === 'button' ? '</button>' : '</a>'
}

interface Source { href: string; domain: string; number: number }

rules.link_open = (tokens, index, options, env = {}, self) => {
  const token = tokens[index]
  const href = String(token.attrGet('href') ?? '')
  if (!web.test(href)) {
    env.link = 'button'
    return fileButton(linkPath(href)!)
  }
  env.link = 'a'
  token.attrSet('title', href)
  const sources = env.sources as Source[] | undefined
  if (sources && sources.length < 6 && !sources.some(source => source.href === href) && URL.canParse(href)) {
    // Search results use "\[n\] [title](<url>)"; retain their original citation numbers.
    const citation = tokens[index - 1]?.content.match(/\[(\d{1,4})\]\s*$/)
    const domain = new URL(href).hostname.replace(/^www\./i, '')
    sources.push({ href, domain, number: citation ? Number(citation[1]) : sources.length + 1 })
  }
  return self.renderToken(tokens, index, options)
}

// Only fixed markup is introduced. Escape every slice of model output, including the fence info.
function highlight(code: string) {
  const pattern = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\\n])*`|\b(?:const|let|var|function|async|await|return|if|else|for|while|in|of|new|class|import|export|from|def|try|catch|throw|true|false|null|echo|cd|curl|npm|ollama)\b/g
  let html = ''
  let offset = 0
  for (const match of code.matchAll(pattern)) {
    const kind = /^\w/.test(match[0]) ? 'keyword' : 'string'
    html += escape(code.slice(offset, match.index)) + `<span class="md-${kind}">${escape(match[0])}</span>`
    offset = match.index + match[0].length
  }
  return html + escape(code.slice(offset))
}

rules.fence = rules.code_block = (tokens, index) => {
  const token = tokens[index]
  const lang = token.info.trim().split(/\s+/, 1)[0] || 'text'
  return `<div class="md-code"><div class="md-code-bar"><span>${escape(lang)}</span>` +
    `<button type="button" data-copy-code aria-label="复制代码">${COPY_ICON_SVG}复制</button></div>` +
    `<pre><code>${highlight(token.content)}</code></pre></div>\n`
}

rules.table_open = (tokens, index) => {
  const columns: { width: number; optional: boolean; numeric: boolean }[] = []
  let col = 0
  for (let i = index + 1; i < tokens.length && tokens[i].type !== 'table_close'; i++) {
    const token = tokens[i]
    if (token.type === 'tr_open') col = 0
    if (token.type !== 'th_open' && token.type !== 'td_open') continue
    const text = tokens[i + 1].content.trim()
    if (token.type === 'th_open') {
      const optional = text === '适合'
      const width = text === '#' ? 28 : optional ? 72 : /^(显存|内存)$/.test(text) ? 86 : 0
      columns.push({ width, optional, numeric: /^(#|序号|显存|内存|数量|价格|耗时)$/.test(text) })
    }
    const column = columns[col++]
    if (column.optional) token.attrSet('class', 'md-optional')
    if (token.type === 'td_open' && (column.numeric || /^[-+¥$]?\d/.test(text))) token.attrJoin('class', 'md-number')
  }
  const fixed = columns.reduce((sum, column) => sum + column.width, 0)
  const flexible = columns.filter(column => !column.width).length
  const optional = columns.filter(column => column.optional).length * 72
  const cols = columns.map(column => {
    if (column.width) return `<col${column.optional ? ' class="md-optional"' : ''} style="width:${column.width}px">`
    return `<col style="width:calc((100% - var(--fixed)) / ${flexible})">`
  }).join('')
  const style = `--wide:${fixed}px;--narrow:${fixed - optional}px;--minimum:${flexible * 80}px`
  return `<div class="md-table" style="${style}"><table><colgroup>${cols}</colgroup>`
}
rules.table_close = () => '</table></div>\n'

interface RenderedAnswer {
  text: string
  blocks: string[]
  sources: Source[]
  stable?: { offset: number; blocks: number; sources: number }
}

// Reparse the unfinished tail. Keep one preceding block as lookbehind for e.g. lists
// and setext headings. Link definitions can change earlier blocks, so reparse those documents.
export function markdownBlocks(text: string, previous?: RenderedAnswer): RenderedAnswer {
  const incremental = !text.includes(']:') && !text.includes('\r')
  let stable = incremental && previous && text.startsWith(previous.text) ? previous.stable : undefined
  const offset = stable?.offset ?? 0
  const blocks = previous?.blocks.slice(0, stable?.blocks ?? 0) ?? []
  const sources = previous?.sources.slice(0, stable?.sources ?? 0) ?? []
  const env = { sources }
  const tokens = renderer.parse(text.slice(offset), env)
  let start = 0
  let cursor = offset
  let boundary = 0
  let lookbehind: typeof stable
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].level !== 0 || tokens[i].nesting === 1) continue
    blocks.push(renderer.renderer.render(tokens.slice(start, i + 1), renderer.options, env))
    start = i + 1
    const line = tokens[start]?.map?.[0]
    if (!incremental || !line) continue
    if (lookbehind) stable = lookbehind
    for (; boundary < line; boundary++) {
      // Line maps are relative to the parsed tail, not the whole answer.
      cursor = text.indexOf('\n', cursor) + 1
    }
    lookbehind = { offset: cursor, blocks: blocks.length, sources: sources.length }
  }
  return { text, blocks, sources, stable }
}

export const markdown = (text: string) => markdownBlocks(text).blocks.join('')
