<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { basicSetup } from 'codemirror'
import { Compartment, EditorState, type Extension, Text } from '@codemirror/state'
import { EditorView, keymap, placeholder as placeholderExt } from '@codemirror/view'
import { markdown } from '@codemirror/lang-markdown'
import { oneDark } from '@codemirror/theme-one-dark'
import { useThemeStore } from '@/stores/themeStore'

/**
 * Markdown 编辑器：CodeMirror 6 + Markdown。
 * 只负责「写」，不渲染预览；高度由外层容器控制，内部撑满。
 */
const props = defineProps<{
  modelValue: string
  placeholder?: string
  autofocus?: boolean
  setup?: (doc: Text) => Extension
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
  /** ⌘/Ctrl + Enter：外层拿去提交表单 */
  submit: []
  cursor: [line: number]
}>()

const theme = useThemeStore()
const host = ref<HTMLDivElement | null>(null)
const themeSlot = new Compartment()
let view: EditorView | null = null

function ecTheme(): Extension {
  return EditorView.theme({
    '&': {
      backgroundColor: 'var(--ec-canvas-subtle)',
      color: 'var(--ec-fg)',
      fontSize: '12.5px',
      height: '100%'
    },
    '.cm-content': {
      fontFamily: 'Menlo, Consolas, "Courier New", monospace',
      padding: '8px 0'
    },
    '.cm-gutters': {
      backgroundColor: 'var(--ec-canvas)',
      color: 'var(--ec-fg-muted)',
      borderRight: '1px solid var(--ec-border)'
    },
    '.cm-activeLine': { backgroundColor: 'var(--ec-canvas-inset)' },
    '.cm-activeLineGutter': { backgroundColor: 'var(--ec-canvas-inset)' },
    '&.cm-focused': { outline: 'none' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--ec-fg)' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': {
      backgroundColor: 'color-mix(in srgb, var(--ec-accent) 28%, transparent) !important'
    },
    '.cm-scroller': { overflow: 'auto' }
  })
}

function themeExtensions(): Extension[] {
  return theme.isDark ? [oneDark, ecTheme()] : [ecTheme()]
}

function extensions(doc: Text): Extension[] {
  return [
    props.setup?.(doc) ?? [basicSetup, markdown()],
    EditorView.lineWrapping,
    placeholderExt(props.placeholder || ''),
    keymap.of([
      {
        key: 'Mod-Enter',
        run: () => {
          emit('submit')
          return true
        }
      }
    ]),
    EditorView.updateListener.of((update) => {
      if (update.selectionSet || update.docChanged) {
        emit('cursor', update.state.doc.lineAt(update.state.selection.main.head).number)
      }
      if (update.docChanged) emit('update:modelValue', update.state.doc.toString())
    }),
    themeSlot.of(themeExtensions())
  ]
}

onMounted(() => {
  if (!host.value) return
  const doc = Text.of(props.modelValue.split(/\r\n?|\n/))
  view = new EditorView({
    parent: host.value,
    state: EditorState.create({ doc, extensions: extensions(doc) })
  })
  if (props.autofocus) void nextTick(() => view?.focus())
})

onBeforeUnmount(() => {
  view?.destroy()
  view = null
})

/** 外部改值（例如撤销、清空）同步进编辑器；相同内容不重复 dispatch。 */
watch(
  () => props.modelValue,
  (value) => {
    if (!view) return
    const current = view.state.doc.toString()
    if (current === value) return
    view.dispatch({ changes: { from: 0, to: current.length, insert: value } })
  }
)

watch(
  () => theme.isDark,
  () => {
    view?.dispatch({ effects: themeSlot.reconfigure(themeExtensions()) })
  }
)

function jumpToLine(line: number) {
  if (!view) return
  const anchor = view.state.doc.line(line).from
  view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'start', yMargin: 36 }) })
  view.focus()
}

defineExpose({
  focus: () => view?.focus(),
  cursorLine: () => view?.state.doc.lineAt(view.state.selection.main.head).number,
  jumpToLine
})
</script>

<template>
  <div ref="host" class="md-editor h-full min-h-0 w-full overflow-hidden" />
</template>

<style scoped>
.md-editor :deep(.cm-editor) {
  height: 100%;
}
</style>
