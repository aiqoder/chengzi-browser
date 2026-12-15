<script setup lang="ts">
/**
 * 书签相关的统一弹窗：右键菜单和书签管理器共用同一套编辑、新建文件夹、重命名与删除确认。
 */
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import {
  address, barFolder, bookmarkDialog, bookmarks, createFolder, deleteFolder, folderOf, folders,
  myBookmarks, profile, removeBookmarks, renameFolder, toast
} from '@/stores/browser'
import UiCombobox from './ui/UiCombobox.vue'

const modal = ref<HTMLDialogElement>()
const first = ref<HTMLInputElement>()
const draft = ref({ name: '', url: '', folder: '' })
const error = ref('')
const state = bookmarkDialog
const folderCount = computed(() => {
  const value = state.value
  if (value?.kind !== 'remove-folder') return 0
  return myBookmarks.value.filter(s => folderOf(s) === value.folder).length
})

watch(state, value => {
  if (!value) {
    error.value = ''
    if (modal.value?.open) modal.value.close()
    return
  }
  error.value = ''
  if (value.kind === 'edit') {
    draft.value = {
      name: value.site?.title || '',
      url: value.site?.url || '',
      folder: value.site ? folderOf(value.site) : value.folder
    }
  } else if (value.kind === 'new-folder' || value.kind === 'rename-folder') {
    draft.value = { name: value.kind === 'rename-folder' ? value.folder : '', url: '', folder: '' }
  }
  nextTick(() => {
    if (modal.value && !modal.value.open) modal.value.showModal()
    first.value?.focus()
    first.value?.select()
  })
})
onUnmounted(() => { if (modal.value?.open) modal.value.close() })

function close() {
  bookmarkDialog.value = null
}
function saveBookmark() {
  if (!profile.value) return
  const url = address(draft.value.url, false)
  if (!url) { error.value = '请输入有效的 HTTP 或 HTTPS 网址'; return }
  const site = state.value?.kind === 'edit' ? state.value.site : undefined
  if (myBookmarks.value.some(s => s !== site && s.url === url)) {
    error.value = '此网址已在书签中'
    return
  }
  const data = {
    title: draft.value.name.trim() || new URL(url).hostname,
    url,
    folder: draft.value.folder.trim() || barFolder
  }
  if (site) Object.assign(site, data)
  else bookmarks.value.unshift({ ...data, profile: profile.value, time: Date.now() })
  toast('书签已保存')
  close()
}
function confirm() {
  const value = state.value
  if (!value) return
  if (value.kind === 'edit') return saveBookmark()
  if (value.kind === 'new-folder') {
    const message = createFolder(draft.value.name)
    if (message) { error.value = message; return }
    toast('已创建文件夹')
    return close()
  }
  if (value.kind === 'rename-folder') {
    const message = renameFolder(value.folder, draft.value.name)
    if (message) { error.value = message; return }
    toast('文件夹已重命名')
    return close()
  }
  if (value.kind === 'remove-sites') {
    removeBookmarks(value.sites)
    toast(value.sites.length > 1 ? `已移除 ${value.sites.length} 个书签` : '已移除书签')
    return close()
  }
  deleteFolder(value.folder)
  toast(`已删除文件夹「${value.folder}」`)
  close()
}
</script>

<template>
  <dialog ref="modal" @cancel.prevent="close" @close="bookmarkDialog = null">
    <form v-if="state" class="stack" @submit.prevent="confirm">
      <template v-if="state.kind === 'edit'">
        <h2>{{ state.site ? '编辑书签' : '添加书签' }}</h2>
        <label>名称<input ref="first" v-model="draft.name" class="field" maxlength="512" autofocus></label>
        <label>网址<input v-model="draft.url" required class="field" placeholder="https://"></label>
        <label>文件夹<UiCombobox v-model="draft.folder" :options="folders" :maxlength="64"
          placeholder="选择或输入新文件夹" aria-label="文件夹" />
          <small>选择已有文件夹，或输入新名称创建文件夹</small></label>
      </template>
      <template v-else-if="state.kind === 'new-folder'">
        <h2>添加文件夹</h2>
        <label>文件夹名称<input ref="first" v-model="draft.name" class="field" maxlength="64"
          placeholder="例如：工作" autofocus></label>
      </template>
      <template v-else-if="state.kind === 'rename-folder'">
        <h2>重命名文件夹</h2>
        <label>文件夹名称<input ref="first" v-model="draft.name" class="field" maxlength="64" autofocus></label>
      </template>
      <template v-else-if="state.kind === 'remove-sites'">
        <h2>删除 {{ state.sites.length }} 条书签？</h2>
        <span v-if="state.sites.length === 1" class="clip">{{ state.sites[0].title }}</span>
        <span v-else>选中的 {{ state.sites.length }} 个书签将被移除，无法撤销。</span>
      </template>
      <template v-else>
        <h2>删除文件夹「{{ state.folder }}」？</h2>
        <span v-if="folderCount">文件夹中的 {{ folderCount }} 个书签也会一并删除，无法撤销。</span>
        <span v-else>此操作无法撤销。</span>
      </template>
      <span v-if="error" class="failure" role="alert">{{ error }}</span>
      <div class="row">
        <span class="spacer" />
        <button class="plain" type="button" @click="close">取消</button>
        <button class="primary">{{ state.kind === 'edit' ? '保存'
          : state.kind === 'new-folder' ? '创建' : state.kind === 'rename-folder' ? '重命名' : '删除' }}</button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
dialog { border: 1px solid var(--line); border-radius: 16px; color: var(--ink); background: var(--paper);
  box-shadow: var(--shadow); width: 420px; padding: 24px; line-height: 1.6 }
dialog::backdrop { background: var(--ec-overlay) }
dialog .stack { grid-template-columns: minmax(0, 1fr) }
h2 { margin: 0; font-size: 16px; font-weight: 550 }
</style>
