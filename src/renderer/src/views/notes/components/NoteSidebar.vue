<script setup lang="ts">
import { computed, nextTick, onDeactivated, ref, watch } from 'vue'
import { ChevronRight, FilePlus2, FileText, Folder, FolderOpen, FolderPlus, ListTree, NotebookPen, Pencil, Search, Trash2, X } from 'lucide-vue-next'
import { useDialog } from '@/components/ui/feedback'
import { notes, noteFolders, noteTitle, removeFolder, type Note, type NoteFolder } from '@/stores/notes'
import type { Heading } from '../markdown'
import FolderDialog from './FolderDialog.vue'

const props = defineProps<{ current?: Note; headings: Heading[]; activeLine: number }>()
const emit = defineEmits<{ open: [id: string]; create: [folder: string]; jump: [line: number] }>()
const outline = ref(false)
const input = ref<HTMLInputElement>()
const tree = ref<HTMLElement>()
const query = ref('')
const collapsed = ref(new Set<string>())
const editing = ref<NoteFolder | null>()
const dialog = useDialog()
const results = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  if (!keyword) return
  return notes.value.filter(note => noteTitle(note).toLowerCase().includes(keyword) || note.text.toLowerCase().includes(keyword))
})

type Row = { depth: number; folder: NoteFolder } | { depth: number; note: Note }
const rows = computed<Row[]>(() => {
  const list: Row[] = []
  if (results.value) return results.value.map(note => ({ depth: 0, note }))
  const byFolder = new Map<string, Note[]>()
  for (const note of notes.value) {
    const key = note.folder || ''
    const group = byFolder.get(key)
    if (group) group.push(note)
    else byFolder.set(key, [note])
  }
  function append(parent: string, depth: number) {
    for (const folder of noteFolders.value) {
      if (folder.parent !== parent) continue
      list.push({ folder, depth })
      if (!collapsed.value.has(folder.id)) append(folder.id, depth + 1)
    }
    for (const note of byFolder.get(parent) || []) list.push({ note, depth })
  }
  append('', 0)
  return list
})

function toggle(id: string) {
  if (!collapsed.value.delete(id)) collapsed.value.add(id)
}
function reveal(folder = '') {
  query.value = ''
  outline.value = false
  while (folder) {
    collapsed.value.delete(folder)
    folder = noteFolders.value.find(f => f.id === folder)?.parent || ''
  }
}
function folderSaved(id: string) {
  editing.value = undefined
  reveal(id)
  nextTick(() => tree.value?.querySelector(`[data-folder="${id}"]`)?.scrollIntoView({ block: 'nearest' }))
}
function confirmRemove(folder: NoteFolder) {
  dialog.warning({
    title: '删除文件夹', content: `删除「${folder.name}」？其中的笔记和子文件夹会移到上一级。`,
    positiveText: '删除', danger: true, onPositiveClick: () => removeFolder(folder)
  })
}
function focusSearch() {
  outline.value = false
  nextTick(() => { input.value?.focus(); input.value?.select() })
}
function showNote() {
  reveal(props.current?.folder)
  nextTick(() => tree.value?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' }))
}
defineExpose({ focusSearch, showNote })
onDeactivated(() => { editing.value = undefined })

const folded = ref(new Set<number>())
watch(() => props.current?.id, () => folded.value.clear())
const sections = computed(() => {
  const visible = []
  let hiddenBelow = 7
  for (const [index, heading] of props.headings.entries()) {
    if (heading.level > hiddenBelow) continue
    const branch = props.headings[index + 1]?.level > heading.level
    const closed = branch && folded.value.has(heading.line)
    visible.push({ ...heading, branch, closed })
    hiddenBelow = closed ? heading.level : 7
  }
  return visible
})
watch([outline, () => props.activeLine], () => {
  if (outline.value) tree.value?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
}, { flush: 'post' })
</script>

<template>
  <aside>
    <header class="row">
      <div class="switch row">
        <button class="row" :aria-pressed="!outline" @click="outline = false"><NotebookPen />笔记</button>
        <button class="row" :aria-pressed="outline" @click="outline = true"><ListTree />大纲</button>
      </div>
      <span class="spacer" />
      <button class="ico" aria-label="新建文件夹" @click="editing = null"><FolderPlus /></button>
      <button class="ico" aria-label="新建笔记" @click="emit('create', '')"><FilePlus2 /></button>
    </header>
    <div v-if="!outline" class="search row">
      <Search /><input ref="input" v-model="query" placeholder="搜索标题和正文" aria-label="搜索笔记" @keydown.esc="query = ''">
      <button v-if="query" class="ico" aria-label="清空搜索" @click="query = ''; focusSearch()"><X /></button>
    </div>
    <nav ref="tree" :aria-label="outline ? 'Markdown 大纲' : '笔记导航'">
      <template v-if="outline">
        <p v-if="!sections.length">暂无大纲<br>用 # 和空格添加标题</p>
        <div v-for="section in sections" :key="section.line" class="entry row heading"
          :class="{ selected: activeLine === section.line }" :style="{ paddingLeft: (section.level - 1) * 13 + 'px' }">
          <button v-if="section.branch" class="ico" :aria-expanded="!section.closed" :aria-label="section.closed ? '展开章节' : '折叠章节'"
            @click="section.closed ? folded.delete(section.line) : folded.add(section.line)">
            <ChevronRight :class="{ open: !section.closed }" />
          </button>
          <button class="label clip" :aria-current="activeLine === section.line ? 'location' : undefined"
            :title="section.label" @click="emit('jump', section.line)">{{ section.label }}</button>
        </div>
      </template>
      <template v-else>
        <p v-if="!rows.length">{{ results ? '没有匹配的笔记' : '暂无笔记' }}</p>
        <template v-for="row in rows" :key="'folder' in row ? row.folder.id : row.note.id">
          <div v-if="'folder' in row" class="entry row folder" :data-folder="row.folder.id"
            :style="{ paddingLeft: Math.min(5, row.depth) * 15 + 'px' }">
            <button class="label row" :aria-expanded="!collapsed.has(row.folder.id)" @click="toggle(row.folder.id)">
              <ChevronRight :class="{ open: !collapsed.has(row.folder.id) }" />
              <Folder v-if="collapsed.has(row.folder.id)" /><FolderOpen v-else />
              <span class="clip" :title="row.folder.name">{{ row.folder.name }}</span>
            </button>
            <button class="ico" aria-label="在文件夹中新建笔记" @click="emit('create', row.folder.id)"><FilePlus2 /></button>
            <button class="ico" aria-label="重命名文件夹" @click="editing = row.folder"><Pencil /></button>
            <button class="ico" aria-label="删除文件夹" @click="confirmRemove(row.folder)"><Trash2 /></button>
          </div>
          <button v-else class="entry row note" :aria-current="current?.id === row.note.id ? 'page' : undefined"
            :style="{ paddingLeft: 24 + Math.min(5, row.depth) * 15 + 'px' }" :title="noteTitle(row.note)" @click="emit('open', row.note.id)">
            <FileText /><span class="clip">{{ noteTitle(row.note) }}</span>
          </button>
        </template>
      </template>
    </nav>
    <footer>{{ outline ? headings.length + ' 个标题' : (results || notes).length + ' 篇笔记' }}</footer>
    <FolderDialog v-if="editing !== undefined" :folder="editing || undefined" @close="editing = undefined" @saved="folderSaved" />
  </aside>
</template>

<style scoped>
aside { display:flex; flex-direction:column; background:var(--glow); border-right:1px solid var(--line); font-size:13px; color:var(--secondary) }
header { height:56px; padding:0 10px 0 14px; gap:1px; flex:none }
.switch { gap:2px; padding:3px; border-radius:9px; background:var(--soft) }
.switch button { justify-content:center; gap:5px; height:27px; width:61px; border-radius:6px }
.switch button[aria-pressed=true] { background:var(--paper); color:var(--ink); font-weight:550; box-shadow:0 1px 3px #0002 }
.switch svg,.search svg { width:15px }
.search { flex:none; margin:3px 14px 9px; border:1px solid var(--line); border-radius:8px; height:33px; padding:0 8px; color:var(--muted); background:var(--paper) }
.search:focus-within { border-color:var(--focus) }
.search input { flex:1; color:var(--ink) }
nav { flex:1; overflow:auto; padding:6px 9px }
nav p { margin:32px 6px; text-align:center; color:var(--muted); line-height:2 }
.entry { width:100%; padding:0 6px; gap:1px; border-radius:7px; margin-bottom:2px; height:34px }
.entry:hover { background:var(--hover) }
.entry.selected,.entry[aria-current] { background:var(--tint); color:var(--accent); font-weight:550 }
.label { flex:1; text-align:left; height:100%; gap:6px }
.note { gap:7px }
.note svg,.folder .label svg { width:16px; color:var(--muted) }
.note[aria-current] svg { color:inherit }
.folder .label svg:first-child,.heading svg { width:12px }
.folder .label svg:nth-child(2) { color:var(--ec-icon-amber) }
.open { transform:rotate(90deg) }
nav .ico,.search .ico { height:24px; width:24px; border-radius:5px }
.folder .ico svg { width:14px }
.folder:not(:hover,:focus-within) .ico { width:0; overflow:hidden }
.heading:not(:has(.ico)) .label { margin-left:25px }
footer { border-top:1px solid var(--line); padding:9px 19px; font-size:12px; color:var(--muted) }
</style>
