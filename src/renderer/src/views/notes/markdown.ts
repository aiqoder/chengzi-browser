import MarkdownIt from 'markdown-it'

const md = new MarkdownIt({ html: false, breaks: true })
// Assistant answers can contain remote trackers and local paths. Never fetch them on open.
md.disable('image')
md.validateLink = href => /^https?:\/\//i.test(href)

export interface Heading {
  line: number
  level: number
  label: string
}

export function parseNote(text: string) {
  const tokens = md.parse(text, {})
  const headings: Heading[] = []
  for (const [index, token] of tokens.entries()) {
    if (token.type !== 'heading_open' || !token.map) continue
    const line = token.map[0] + 1
    const label = tokens[index + 1].children?.map(child =>
      child.type.endsWith('break') ? ' ' : child.content
    ).join('').trim()
    headings.push({ line, level: Number(token.tag[1]), label: label || '无标题' })
    token.attrSet('data-line', String(line))
  }
  return { headings, render: () => md.renderer.render(tokens, md.options, {}) }
}
