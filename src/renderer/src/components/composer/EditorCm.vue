<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { history, historyKeymap, insertNewline, standardKeymap } from '@codemirror/commands'
import { EditorState } from '@codemirror/state'
import { EditorView, keymap, placeholder, type Rect, type ViewUpdate } from '@codemirror/view'
import OverlayScrollbar from '../ui/OverlayScrollbar.vue'
import { useMessage } from '../ui/feedback'
import SkillSlashMenu from './SkillSlashMenu.vue'
import { applySkillPick, backspaceChip, hasChipAt, selectedSkills, skillChips } from './chips/skillChip'
import { filterSkills, findSlashToken, limitText, maxLength, type Skill, type SlashToken } from './lib/skillSlash'

const props = defineProps<{ modelValue: string; skills: Skill[] }>()
const emit = defineEmits<{
  'update:modelValue': [value: string]
  selected: [names: string[]]
  focus: []
  submit: [steer: boolean]
}>()
const host = ref<HTMLElement>()
const scroller = shallowRef<HTMLElement>()
const token = shallowRef<SlashToken | null>(null)
const caret = shallowRef<Rect | null>(null)
const options = computed(() => token.value ? filterSkills(props.skills, token.value.query) : [])
const active = ref(0)
const message = useMessage()
let view: EditorView | undefined
let composing = false

function closeMenu() {
  token.value = null
  caret.value = null
}

function measureCaret() {
  if (!token.value || !view) return
  view.requestMeasure({
    key: measureCaret,
    read: editor => editor.coordsAtPos(editor.state.selection.main.head),
    write: rect => { if (token.value) caret.value = rect }
  })
}

function suggest() {
  if (!view || composing || view.compositionStarted || !view.hasFocus) return closeMenu()
  const { state } = view
  const { empty, head } = state.selection.main
  const match = empty && findSlashToken(state.doc.toString(), head)
  if (!match || hasChipAt(state, match.start)) return closeMenu()
  token.value = match
  active.value = 0
  measureCaret()
}

function move(step: number) {
  const count = options.value.length
  if (!count) return false
  active.value = (active.value + step + count) % count
  return true
}

function pick(name?: string) {
  if (!name || !view || !token.value) return false
  if (!applySkillPick(view, token.value, name)) message.warning(`输入不能超过 ${maxLength} 个字符`)
  closeMenu()
  return true
}

function submit(steer = false) {
  closeMenu()
  emit('submit', steer)
  return true
}

function guardIME(event: KeyboardEvent) {
  // 不调用 preventDefault，候选确认、翻页和撤销都由输入法接管。
  if (composing || event.isComposing || event.keyCode === 229 || view?.compositionStarted) {
    event.stopPropagation()
  }
}

function updated(update: ViewUpdate) {
  if (update.docChanged) {
    emit('update:modelValue', update.state.doc.toString())
    emit('selected', selectedSkills(update.state))
    const typed = update.transactions.some(tr => tr.isUserEvent('input.type') || tr.isUserEvent('delete.backward'))
    if (typed) suggest()
    else closeMenu()
  } else if (update.selectionSet) closeMenu()
  else if (update.geometryChanged) measureCaret()
}

function createState(value: string) {
  const doc = limitText(value)
  if (doc !== value) emit('update:modelValue', doc)
  return EditorState.create({
    doc,
    selection: { anchor: doc.length },
    extensions: [
      history(),
      skillChips,
      EditorView.lineWrapping,
      EditorView.contentAttributes.of({ 'aria-label': '消息，输入 / 选择技能', 'aria-multiline': 'true' }),
      placeholder('描述任务，输入 / 使用技能'),
      EditorView.clipboardInputFilter.of((text, state) => {
        const { from, to } = state.selection.main
        return limitText(text, maxLength - state.doc.length + to - from)
      }),
      keymap.of([
        { key: 'ArrowUp', run: () => move(-1) },
        { key: 'ArrowDown', run: () => move(1) },
        { key: 'Tab', run: () => pick(options.value[active.value]?.name) },
        { key: 'Escape', run: () => {
          if (!token.value) return false
          closeMenu()
          return true
        }},
        { key: 'Enter', run: () => pick(options.value[active.value]?.name) || submit(), shift: insertNewline },
        { key: 'Mod-Enter', run: () => submit(true) },
        { key: 'Backspace', run: backspaceChip },
        ...historyKeymap,
        ...standardKeymap
      ]),
      EditorView.updateListener.of(updated)
    ]
  })
}

onMounted(() => {
  view = new EditorView({ parent: host.value, state: createState(props.modelValue) })
  scroller.value = view.scrollDOM
  emit('selected', [])
})
onBeforeUnmount(() => {
  view?.destroy()
  view = undefined
})

watch(() => props.modelValue, value => {
  if (!view || view.state.doc.toString() === value) return
  // 父级清空、切换会话或填入建议时，不把上一份草稿的撤销栈带过去。
  closeMenu()
  composing = false
  view.setState(createState(value))
  emit('selected', [])
})

defineExpose({ focus: () => view?.focus() })
</script>

<template>
  <div class="editor">
    <div ref="host" @focusin="emit('focus')" @focusout="closeMenu" @scroll.capture="measureCaret"
      @keydown.capture="guardIME" @compositionstart="composing = true; closeMenu()"
      @compositionend="composing = false; suggest()" />
    <OverlayScrollbar :target="scroller" />
    <SkillSlashMenu v-if="caret && options.length" :key="`${caret.left}:${caret.top}`"
      :options="options" :active="active" :caret="caret"
      @highlight="active = $event" @close="closeMenu" @pick="pick" />
  </div>
</template>

<style scoped>
.editor { position: relative; min-width: 0; margin: 0 0 6px }
.editor :deep(.cm-editor) { outline: none; color: var(--ec-fg); font-size: 15px }
.editor :deep(.cm-scroller) {
  font: inherit;
  line-height: 1.6;
  max-height: min(220px, 30vh);
  min-height: 48px;
  overflow: auto;
  scrollbar-width: none;
  overscroll-behavior: contain;
}
.editor :deep(.cm-line) { padding:0 }
.editor :deep(.cm-content) { padding:0; caret-color: var(--ec-fg); user-select: text }
.editor :deep(.cm-placeholder) { color: var(--ec-fg-muted) }
.editor :deep(.skill-label) {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  vertical-align: middle;
  padding: 0 2px 0 7px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--ec-attention) 14%, transparent);
  color: var(--ec-attention);
  font-size: var(--ec-text-meta);
  line-height: 20px;
  overflow-wrap: anywhere;
}
.editor :deep(.skill-label .ui-btn) {
  min-height: 16px;
  width: 16px;
  height: 16px;
  padding: 0;
  border-radius: 50%;
  color: inherit;
}
</style>
