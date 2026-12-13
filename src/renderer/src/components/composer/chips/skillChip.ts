import { invertedEffects, isolateHistory } from '@codemirror/commands'
import { EditorState, StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import { h, render } from 'vue'
import XIcon from '../../icons/XIcon.vue'
import UiButton from '../../ui/UiButton.vue'
import { maxLength, type SlashToken } from '../lib/skillSlash'

class SkillChipWidget extends WidgetType {
  constructor(readonly name: string) { super() }

  eq(other: SkillChipWidget) { return this.name === other.name }

  toDOM(view: EditorView) {
    const el = document.createElement('span')
    el.className = 'cm-skill-chip'
    el.dataset.skill = this.name
    render(h('span', { class: 'skill-label' }, [
      `/${this.name}`,
      h(UiButton, {
        quaternary: true, size: 'tiny', tabindex: -1, 'aria-label': `移除技能 ${this.name}`,
        onMousedown: (event: MouseEvent) => event.preventDefault(),
        onClick: () => {
          const from = view.posAtDOM(el)
          removeChip(view, from, from + this.name.length + 1)
          view.focus()
        }
      }, () => h(XIcon, { width: 13, height: 13 }))
    ]), el)
    return el
  }

  destroy(el: HTMLElement) { render(null, el) }
}

// 只有菜单选择能产生装饰。撤销/重做同时恢复当时的装饰，不能按文本重新识别。
const restore = StateEffect.define<DecorationSet>()
const add = StateEffect.define<{ from: number; name: string }>()
const chips = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = value.map(tr.changes)
    for (const effect of tr.effects) {
      if (effect.is(restore)) next = effect.value
      if (effect.is(add)) {
        const { from, name } = effect.value
        const chip = Decoration.replace({ widget: new SkillChipWidget(name) })
        next = next.update({ add: [chip.range(from, from + name.length + 1)] })
      }
    }
    return next
  },
  provide: field => [
    EditorView.decorations.from(field),
    EditorView.atomicRanges.of(view => view.state.field(field))
  ]
})

export const skillChips = [
  chips,
  invertedEffects.of(tr => tr.docChanged ? [restore.of(tr.startState.field(chips))] : []),
  // 原生输入、拖放等非键盘操作也不允许只改半个胶囊。
  EditorState.changeFilter.of(tr => {
    if (tr.newDoc.length > maxLength) return false
    let valid = true
    tr.changes.iterChangedRanges((start, end) => {
      tr.startState.field(chips).between(start, end, (from, to) => {
        if ((start > from && start < to) || (end > from && end < to)) valid = false
      })
    })
    return valid
  })
]

export function selectedSkills(state: EditorState): string[] {
  const names = new Set<string>()
  for (const it = state.field(chips).iter(); it.value; it.next()) {
    names.add(state.sliceDoc(it.from + 1, it.to))
  }
  return [...names]
}

export function hasChipAt(state: EditorState, pos: number): boolean {
  let found = false
  state.field(chips).between(pos, pos, (from, to) => {
    if (pos >= from && pos < to) found = true
  })
  return found
}

export function applySkillPick(view: EditorView, token: SlashToken, name: string) {
  const from = token.start
  const to = view.state.selection.main.head
  const insert = `/${name} `
  if (view.state.doc.length - (to - from) + insert.length > maxLength) return false
  view.dispatch({
    changes: { from, to, insert },
    effects: add.of({ from, name }),
    selection: { anchor: from + insert.length },
    annotations: isolateHistory.of('full'),
    userEvent: 'input.complete',
    scrollIntoView: true
  })
  return true
}

function removeChip(view: EditorView, from: number, to: number) {
  if (view.state.sliceDoc(to, to + 1) === ' ') to++
  view.dispatch({
    changes: { from, to },
    selection: { anchor: from },
    annotations: isolateHistory.of('full'),
    userEvent: 'delete.skill',
    scrollIntoView: true
  })
}

export function backspaceChip(view: EditorView): boolean {
  const { empty, head } = view.state.selection.main
  if (!empty || !head) return false
  const end = view.state.sliceDoc(head - 1, head) === ' ' ? head - 1 : head
  let start: number | undefined
  view.state.field(chips).between(end, end, (from, to) => {
    if (to === end) start = from
  })
  if (start === undefined) return false
  removeChip(view, start, end)
  return true
}
