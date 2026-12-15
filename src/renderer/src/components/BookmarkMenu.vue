<script setup lang="ts">
/**
 * 书签右键菜单。和标签菜单一样用 Popover API 贴在点击位置，
 * 覆盖书签栏、书签列表和文件夹三处的操作。
 */
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import {
  BookMarked, ClipboardPaste, Copy, ExternalLink, Folder, FolderPlus, Pencil, Scissors, Trash2
} from 'lucide-vue-next'
import type { Site } from '../../../shared/types'
import {
  barFolder, bookmarkClip, bookmarkDialog, clipBookmarks, fixedFolders, folderOf, manage,
  myBookmarks, navigate, pasteBookmarks, toast
} from '@/stores/browser'

type MenuTarget =
  | { kind: 'site'; site: Site }
  | { kind: 'folder'; folder: string }
  | { kind: 'blank'; folder: string }

const props = withDefaults(defineProps<{
  target: MenuTarget
  x: number
  y: number
  align?: 'left' | 'right'
  showManager?: boolean
}>(), { align: 'left', showManager: true })
const emit = defineEmits<{ close: [] }>()
const el = ref<HTMLElement>()

const rows = computed<Site[]>(() => {
  const target = props.target
  if (target.kind === 'site') return [target.site]
  if (target.kind === 'folder') return myBookmarks.value.filter(s => folderOf(s) === target.folder)
  return []
})
const parentFolder = computed(() => {
  const target = props.target
  return target.kind === 'site' ? folderOf(target.site) : target.folder
})
const fixedTarget = computed(() => props.target.kind === 'folder' && fixedFolders.has(props.target.folder))
const hasRows = computed(() => props.target.kind !== 'blank')
const canPaste = computed(() => !!bookmarkClip.value && !!props.target)
const pasteFolder = computed(() => {
  const target = props.target
  if (target.kind === 'blank') return target.folder || barFolder
  return parentFolder.value || barFolder
})

function dismiss() {
  emit('close')
}
function closeMenu() {
  // Close the native popover before opening a modal dialog.  Otherwise both
  // top-layer entries can overlap during Vue's update and leave the popover's
  // backdrop blocking the web contents.
  el.value?.hidePopover()
  emit('close')
}
function open() {
  if (props.target.kind !== 'site') return
  closeMenu()
  navigate(props.target.site.url, true, false)
}
function rename() {
  const target = props.target
  closeMenu()
  if (target.kind === 'site') bookmarkDialog.value = { kind: 'edit', site: target.site, folder: folderOf(target.site) }
  else if (target.kind === 'folder' && !fixedFolders.has(target.folder)) {
    bookmarkDialog.value = { kind: 'rename-folder', folder: target.folder }
  }
}
function cut() {
  clipBookmarks(rows.value, true, props.target.kind === 'folder' ? props.target.folder : undefined)
  closeMenu()
}
function copy() {
  clipBookmarks(rows.value, false, props.target.kind === 'folder' ? props.target.folder : undefined)
  closeMenu()
}
function paste() {
  if (!pasteBookmarks(pasteFolder.value)) toast('剪贴板中没有可粘贴的书签')
  closeMenu()
}
function remove() {
  const target = props.target
  closeMenu()
  if (target.kind === 'site') bookmarkDialog.value = { kind: 'remove-sites', sites: [target.site] }
  else if (target.kind === 'folder' && !fixedFolders.has(target.folder)) {
    bookmarkDialog.value = { kind: 'remove-folder', folder: target.folder }
  }
}
function addPage() {
  closeMenu()
  bookmarkDialog.value = { kind: 'edit', folder: parentFolder.value || barFolder }
}
function addFolder() {
  closeMenu()
  bookmarkDialog.value = { kind: 'new-folder' }
}
function openManager() {
  closeMenu()
  manage('bookmarks')
}
function outside(event: Event) {
  if (!el.value?.contains(event.target as Node)) dismiss()
}
function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    dismiss()
  }
}

onMounted(async () => {
  await nextTick()
  const node = el.value
  if (!node) return
  node.showPopover()
  const width = node.offsetWidth
  const height = node.offsetHeight
  const left = props.align === 'right' ? props.x - width : props.x
  node.style.left = `${Math.max(8, Math.min(left, innerWidth - width - 8))}px`
  node.style.top = `${Math.max(8, Math.min(props.y, innerHeight - height - 8))}px`
  node.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
  window.addEventListener('pointerdown', outside, true)
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('blur', dismiss)
  window.addEventListener('resize', dismiss)
  window.addEventListener('scroll', dismiss, true)
})
onUnmounted(() => {
  window.removeEventListener('pointerdown', outside, true)
  window.removeEventListener('keydown', onKey, true)
  window.removeEventListener('blur', dismiss)
  window.removeEventListener('resize', dismiss)
  window.removeEventListener('scroll', dismiss, true)
  el.value?.hidePopover()
})
</script>

<template>
  <div ref="el" popover="manual" class="bookmark-menu" role="menu" aria-label="书签操作">
    <button v-if="target.kind === 'site'" class="row" role="menuitem" @click="open">
      <ExternalLink />在新标签页中打开
    </button>
    <hr v-if="target.kind === 'site'">
    <button v-if="hasRows" class="row" role="menuitem" :disabled="fixedTarget" @click="rename">
      <component :is="target.kind === 'folder' ? Folder : Pencil" />重命名...
    </button>
    <hr v-if="hasRows">
    <button v-if="hasRows" class="row" role="menuitem" @click="cut"><Scissors />剪切</button>
    <button v-if="hasRows" class="row" role="menuitem" @click="copy"><Copy />复制</button>
    <button class="row" role="menuitem" :disabled="!canPaste" @click="paste"><ClipboardPaste />粘贴</button>
    <hr v-if="hasRows">
    <button v-if="hasRows" class="row" role="menuitem" :disabled="fixedTarget" @click="remove">
      <Trash2 />删除
    </button>
    <hr v-if="hasRows">
    <button class="row" role="menuitem" @click="addPage"><BookMarked />添加网页...</button>
    <button class="row" role="menuitem" @click="addFolder"><FolderPlus />添加文件夹...</button>
    <template v-if="showManager">
      <hr>
      <button class="row" role="menuitem" @click="openManager"><BookMarked />打开书签管理器</button>
    </template>
  </div>
</template>

<style scoped>
.bookmark-menu {
  position: fixed; inset: auto; margin: 0; width: 224px; padding: 6px;
  border: 1px solid var(--line); border-radius: 14px; background: var(--paper); color: var(--ink);
  box-shadow: 0 2px 6px #0002, 0 12px 32px #0002; font-size: 13px;
}
.bookmark-menu button { width: 100%; padding: 0 10px; gap: 10px; height: 34px; border-radius: 8px; text-align: left }
.bookmark-menu button:not(:disabled):hover { background: var(--hover) }
.bookmark-menu button:focus-visible { background: var(--tint); outline: none }
.bookmark-menu button:disabled { color: var(--muted); cursor: default }
.bookmark-menu svg { width: 15px; height: 15px; flex: none; color: var(--secondary) }
.bookmark-menu hr { border: 0; border-top: 1px solid var(--line); margin: 5px -6px }
</style>
