import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { defaultHighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language'
import { Compartment, EditorState, type Extension, type Range, type Text } from '@codemirror/state'
import { Decoration, EditorView, highlightActiveLine, keymap, ViewPlugin, type ViewUpdate } from '@codemirror/view'

const delimiter = Decoration.mark({ class: 'md-delimiter' })
const code = Decoration.mark({ class: 'md-inline' })

// Keep the text nodes stable when moving the caret. Only the active line's CSS changes.
function decorate(view: EditorView) {
  const { state } = view
  const ranges: Range<Decoration>[] = []
  const tree = syntaxTree(state)
  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from, to,
      enter({ name, from, to, node }) {
        const heading = /^(?:ATX|Setext)Heading([1-6])$/.exec(name)
        if (heading) {
          ranges.push(Decoration.line({ class: `md-h${heading[1]}` }).range(state.doc.lineAt(from).from))
        } else if (name === 'InlineCode') {
          ranges.push(code.range(from, to))
        } else if (name === 'HeaderMark' && node.parent?.name.startsWith('ATX')) {
          const line = state.doc.lineAt(from)
          if (from === node.parent.from) to += line.text.slice(to - line.from).match(/^[ \t]*/)?.[0].length ?? 0
          ranges.push(delimiter.range(from, to))
        } else if (name === 'EmphasisMark' || (name === 'CodeMark' && node.parent?.name === 'InlineCode')) {
          ranges.push(delimiter.range(from, to))
        }
      }
    })
  }
  return Decoration.set(ranges, true)
}

const formatting = ViewPlugin.fromClass(class {
  decorations
  constructor(view: EditorView) {
    this.decorations = decorate(view)
  }
  update(update: ViewUpdate) {
    if (update.docChanged || update.viewportChanged || syntaxTree(update.state) !== syntaxTree(update.startState)) {
      this.decorations = decorate(update.view)
    }
  }
}, { decorations: plugin => plugin.decorations })

// CodeMirror virtualizes by line. One long, markup-heavy line can still create
// thousands of spans in the focused editor, even if only a few rows are visible.
const maxLine = 4096
function longLine(doc: Text, from: number, to: number) {
  if (doc.length <= maxLine) return false
  for (let pos = from; pos <= to;) {
    const line = doc.lineAt(pos)
    if (line.length > maxLine) return true
    pos = line.to + 1
  }
  return false
}

export function writing(doc: Text): Extension {
  const style = new Compartment()
  const rich = [
    markdown({ completeHTMLTags: false }),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    highlightActiveLine(), formatting
  ]
  return [
    history(), keymap.of([...defaultKeymap, ...historyKeymap]),
    EditorView.contentAttributes.of({ 'aria-label': '编辑笔记', spellcheck: 'false' }),
    style.of(longLine(doc, 0, doc.length) ? [] : rich),
    EditorState.transactionExtender.of(tr => {
      if (!tr.docChanged || style.get(tr.startState) !== rich) return null
      let simplify = false
      tr.changes.iterChangedRanges((_a, _b, from, to) => {
        if (longLine(tr.newDoc, from, to)) simplify = true
      })
      // Keep source mode for this editing session so undo and typing never
      // repeatedly tear down and reinstall the parser near the threshold.
      return simplify ? { effects: style.reconfigure([]) } : null
    })
  ]
}
