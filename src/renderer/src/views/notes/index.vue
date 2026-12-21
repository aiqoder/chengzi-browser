<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useElementSize } from '@vueuse/core'
import { BookOpen, ChevronDown, Copy, FolderInput, NotebookPen, PanelLeft, Pencil, Plus, Trash2 } from 'lucide-vue-next'
import { copy, navigate } from '@/stores/browser'
import { addNote, folderPaths, notes, noteTitle, type Note } from '@/stores/notes'
import { useDialog } from '@/components/ui/feedback'
import MarkdownEditor from '@/components/ui/MarkdownEditor.vue'
import NoteSidebar from './components/NoteSidebar.vue'
import { parseNote } from './markdown'
import { writing } from './writing'

const root = ref<HTMLElement>()
const { width } = useElementSize(root)
const narrow = computed(() => width.value > 0 && width.value < 690)
const hidden = ref(false)
watch(narrow, small => { hidden.value = small })
const sidebar = ref<InstanceType<typeof NoteSidebar>>()
const preview = ref<HTMLElement>()
const editor = ref<InstanceType<typeof MarkdownEditor>>()
const selected = ref(notes.value[0]?.id)
const current = computed(() => notes.value.find(n => n.id === selected.value) ?? notes.value[0])
const editing = ref(false)
const editorOpened = ref(false)
const parsed = computed(() => parseNote(current.value?.text || ''))
const headings = computed(() => parsed.value.headings)
const html = computed(() => parsed.value.render())
const line = ref(1)
const sectionAt = (position: number) => headings.value.findLast(h => h.line <= position)?.line ?? 0
const activeLine = computed(() => sectionAt(line.value))
let jumpScrollTop: number | undefined
const dialog = useDialog()

function focusSearch() {
  hidden.value = false
  sidebar.value?.focusSearch()
}
defineExpose({ focusSearch })

function open(id: string) {
  if (narrow.value) hidden.value = true
  selected.value = id
}
watch(() => current.value?.id, id => {
  selected.value = id
  jumpScrollTop = undefined
  line.value = 1
  editing.value = editorOpened.value = !!current.value && !current.value.text
}, { immediate: true })

function create(folder = '') {
  open(addNote('', folder))
  nextTick(() => {
    sidebar.value?.showNote()
    editor.value?.focus()
  })
}
function move(event: Event) {
  if (!current.value) return
  current.value.folder = (event.target as HTMLSelectElement).value
  nextTick(() => sidebar.value?.showNote())
}
function remove(note: Note) {
  dialog.warning({
    title: '删除笔记', content: `确定删除「${noteTitle(note)}」？删除后无法恢复。`,
    positiveText: '删除', danger: true, onPositiveClick() {
      const index = notes.value.findIndex(n => n.id === note.id)
      if (index < 0) return
      notes.value.splice(index, 1)
      selected.value = (notes.value[index] ?? notes.value[index - 1])?.id
    }
  })
}
function jump(target: number) {
  if (narrow.value) hidden.value = true
  line.value = target
  if (editing.value) editor.value?.jumpToLine(target)
  else if (preview.value) {
    preview.value.querySelector(`[data-line="${target}"]`)?.scrollIntoView({ block: 'start' })
    // Near the end the browser clamps the scroll offset. Keep the heading the user chose.
    jumpScrollTop = preview.value.scrollTop
  }
}
function trackSection() {
  const area = preview.value
  if (!area || area.scrollTop === jumpScrollTop) return
  jumpScrollTop = undefined
  const top = area.getBoundingClientRect().top + 52
  let visible = 1
  for (const node of area.querySelectorAll<HTMLElement>('[data-line]')) {
    if (node.getBoundingClientRect().top > top) break
    visible = Number(node.dataset.line)
  }
  line.value = visible
}
function switchMode(write: boolean) {
  if (editing.value === write) return
  const section = activeLine.value
  editing.value = write
  if (write) editorOpened.value = true
  nextTick(() => {
    if (write) {
      const cursor = editor.value?.cursorLine() ?? 1
      if (sectionAt(cursor) === section) {
        line.value = cursor
        editor.value?.focus()
      } else editor.value?.jumpToLine(section || 1)
    } else if (section) jump(section)
    else preview.value?.scrollTo(0, 0)
  })
}
function follow(event: MouseEvent) {
  const link = (event.target as Element).closest('a')
  if (link && event.button !== 2) navigate(link.href, true, false)
}
</script>

<template>
  <section ref="root" class="notes" :class="{ narrow }">
    <button v-if="narrow && !hidden" class="shade" aria-label="收起导航" @click="hidden = true" />
    <NoteSidebar v-show="!hidden" ref="sidebar" class="sidebar" :current="current" :headings="headings" :active-line="activeLine"
      @open="open" @create="create" @jump="jump" />
    <div class="document">
      <header class="row">
        <button class="ico" aria-label="切换笔记导航" :aria-expanded="!hidden" @click="hidden = !hidden"><PanelLeft /></button>
        <template v-if="current">
          <input :key="current.id" v-model="current.title" class="title" :placeholder="noteTitle(current)" maxlength="100"
            aria-label="笔记标题" title="重命名笔记" @keydown.enter="($event.target as HTMLInputElement).blur()"
            @blur="current.title = current.title?.trim()">
          <div class="modes row">
            <button class="row" :aria-pressed="editing" @click="switchMode(true)"><Pencil />编辑</button>
            <button class="row" :aria-pressed="!editing" @click="switchMode(false)"><BookOpen />预览</button>
          </div>
          <button class="ico" aria-label="复制 Markdown" @click="copy(current.text)"><Copy /></button>
          <button class="ico delete" aria-label="删除笔记" @click="remove(current)"><Trash2 /></button>
        </template>
        <b v-else>阅读笔记</b>
      </header>
      <template v-if="current">
        <MarkdownEditor v-if="editorOpened" v-show="editing" :key="current.id" ref="editor" v-model="current.text"
          class="editor" :setup="writing" placeholder="开始写作，输入 # 和空格创建标题…" @cursor="line = $event" />
        <div v-if="!editing" :key="'preview-' + current.id" ref="preview" class="preview" @scroll="trackSection"
          @click.prevent="follow" @auxclick.prevent="follow" @dblclick="switchMode(true)">
          <article v-if="current.text.trim()" class="markdown" v-html="html" />
          <button v-else class="plain" @click="switchMode(true)">这篇笔记还是空的，点击开始编辑</button>
        </div>
        <footer class="row">
          <label class="row" title="移动到文件夹">
            <FolderInput />
            <span class="clip">{{ folderPaths.find(f => f.id === current?.folder)?.path || '根目录' }}</span><ChevronDown />
            <select aria-label="移动到文件夹" :value="current.folder || ''" @change="move">
              <option value="">根目录</option>
              <option v-for="folder in folderPaths" :key="folder.id" :value="folder.id">{{ folder.path }}</option>
            </select>
          </label>
          <span class="spacer" />
          <time>{{ new Date(current.time).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }) }} 创建</time>
          <span>{{ current.text.replace(/\s/g, '').length }} 字</span>
        </footer>
      </template>
      <div v-else class="empty">
        <NotebookPen />
        <h2>写下第一篇阅读笔记</h2>
        <p>用 Markdown 记录想法，也可以从助手回答下方保存笔记。</p>
        <button class="primary row" @click="create()"><Plus />新建笔记</button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.notes { position:absolute; inset:0; display:flex; background:var(--paper); container-type:inline-size }
.sidebar { flex:none; width:clamp(234px,22cqw,310px) }
.narrow .sidebar { position:absolute; inset:0 auto 0 0; z-index:2; box-shadow:var(--shadow) }
.shade { position:absolute; inset:0; background:var(--ec-overlay); z-index:1 }
.document { flex:1; min-width:0; display:flex; flex-direction:column; container-type:inline-size }
header { flex:none; height:56px; padding:0 17px; border-bottom:1px solid var(--line); gap:5px }
.title { flex:1; font-weight:550; padding:6px 8px; border-radius:6px; text-overflow:ellipsis }
.title::placeholder { color:var(--ink); opacity:1 }
.title:hover,.title:focus { background:var(--soft) }
.title:focus { box-shadow:0 0 0 1px var(--focus) }
.modes { gap:2px; padding:3px; margin:0 9px; border-radius:9px; background:var(--soft); font-size:13px; color:var(--secondary) }
.modes button { flex:none; gap:5px; padding:5px 11px; border-radius:6px }
.modes svg { width:14px; height:14px }
.modes button[aria-pressed=true] { background:var(--paper); box-shadow:0 1px 3px #0002; color:var(--ink); font-weight:550 }
.delete:hover { color:var(--danger) }
.empty { flex:1; display:grid; align-content:center; justify-items:center; padding:24px 24px 10vh; text-align:center }
.empty > svg { width:50px; height:50px; stroke-width:1.35; color:var(--accent) }
.empty h2 { margin:22px 0 8px; font-size:22px; font-weight:600 }
.empty p { margin:0 0 24px; color:var(--muted); line-height:1.8 }
footer { border-top:1px solid var(--line); padding:0 18px; font-size:12px; color:var(--muted); gap:18px; height:36px; flex:none }
footer label { position:relative; max-width:45%; gap:5px }
footer label:focus-within,footer label:hover { color:var(--accent) }
footer select { position:absolute; inset:0; opacity:0; width:100% }
footer svg { width:15px }
footer svg:last-of-type { width:12px }
.preview,.editor { flex:1; min-height:0; overflow:auto }
.preview { user-select:text; scroll-padding-top:36px }
.preview > button { display:block; margin:20vh auto }
.markdown,.editor :deep(.cm-content) {
  margin:0 auto; max-width:860px; padding:clamp(24px,5cqw,48px) clamp(20px,6cqw,52px) 45cqh;
  font:16px/1.9 "Charter","PingFang SC","Microsoft YaHei",sans-serif; letter-spacing:.01em
}
.markdown :deep(:is(h1,h2,h3,h4,h5,h6)) { line-height:1.45; margin:1.55em 0 .55em; scroll-margin-top:0; font-weight:650 }
.markdown :deep(h1),.editor :deep(.md-h1) { font-size:2em }
.markdown :deep(h2),.editor :deep(.md-h2) { font-size:1.55em }
.markdown :deep(h3),.editor :deep(.md-h3) { font-size:1.28em }
.markdown :deep(h4),.editor :deep(.md-h4) { font-size:1.12em }
.markdown :deep(h5),.markdown :deep(h6) { font-size:1em }
.markdown :deep(:is(h1,h2)) { padding-bottom:.28em; border-bottom:1px solid var(--line) }
.markdown :deep(> :first-child) { margin-top:0 }
.markdown :deep(blockquote) { margin:1.25em 0; padding-left:1em; border-color:var(--solid) }
.markdown :deep(:is(pre,table)) { margin:1.4em 0; font-size:14px; line-height:1.7 }
.markdown :deep(pre) { padding:18px 21px }
.markdown :deep(th) { background:var(--soft) }
.markdown :deep(:is(th,td)) { padding:7px 12px }
.markdown :deep(hr) { border:0; border-top:1px solid var(--line); margin:2em 0 }
.editor { overflow:hidden }
.editor :deep(.cm-editor) { font-size:16px; background:var(--paper) }
.editor :deep(.cm-scroller) { font-family:inherit; line-height:1.9 }
.editor :deep(.cm-line) { padding:0 }
.editor :deep(.cm-activeLine) { background:transparent }
.editor :deep(.cm-line[class*="md-h"] span) { text-decoration:none; color:var(--ink); font-weight:650 }
.editor :deep(.cm-line:not(.cm-activeLine) .md-delimiter) { font-size:0; letter-spacing:0 }
.editor :deep(.cm-activeLine .md-delimiter) { color:var(--muted) }
.editor :deep(.md-inline) { font: .91em Menlo,Consolas,monospace; background:var(--soft); border-radius:4px; padding:2px 4px }
.editor :deep(.cm-placeholder) { color:var(--muted) }
@container (max-width:580px) {
  header { padding:0 8px; gap:2px }
  .modes { margin:0 3px }
  .modes button { padding:5px 8px }
  .modes svg,time { display:none }
}
</style>
