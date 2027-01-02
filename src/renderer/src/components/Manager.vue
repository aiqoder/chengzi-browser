<script setup lang="ts">
import { defineAsyncComponent, ref, watch } from 'vue'
import { BookMarked, Download, History, Puzzle, Search, Settings, X } from 'lucide-vue-next'
import { pageTitles, type ManagementPage } from '../../../shared/browser-extra'
import { settingsSection } from '@/stores/browser'
import SiteManager from './SiteManager.vue'
import ExtensionsPanel from './ExtensionsPanel.vue'
import DownloadsPanel from './DownloadsPanel.vue'
import SettingsPage from './SettingsPage.vue'

const NotesPage = defineAsyncComponent(() => import('@/views/notes/index.vue'))
const notesPage = ref<{ focusSearch(): void }>()
defineEmits<{ plugin: [id?: string] }>()
const props = defineProps<{ page: ManagementPage }>()
const icons = { bookmarks: BookMarked, history: History, downloads: Download, extensions: Puzzle, settings: Settings }
const query = ref('')
const input = ref<HTMLInputElement>()
watch(settingsSection, () => {
  if (props.page === 'settings') query.value = ''
})
function focusSearch() {
  if (props.page === 'notes') return notesPage.value?.focusSearch()
  input.value?.focus()
  input.value?.select()
}
defineExpose({ focusSearch })
</script>

<template>
  <NotesPage v-if="page === 'notes'" ref="notesPage" />
  <section v-else class="manager">
    <header class="row">
      <h1 class="row"><component :is="icons[page]" />{{ pageTitles[page] }}</h1>
      <div class="row manager-search">
        <Search />
        <input ref="input" v-model="query" autocomplete="off" spellcheck="false"
          :placeholder="`搜索${page === 'bookmarks' ? '书签' : pageTitles[page]}`" @keydown.esc="query = ''">
        <button v-if="query" class="ico" title="清空搜索" @click="query = ''; focusSearch()"><X /></button>
      </div>
    </header>
    <SettingsPage v-if="page === 'settings'" :query="query" @clear="query = ''" />
    <ExtensionsPanel @plugin="$emit('plugin', $event)" v-else-if="page === 'extensions'" :query="query" />
    <DownloadsPanel v-else-if="page === 'downloads'" :query="query" />
    <SiteManager v-else :page="page" :query="query" @clear="query = ''" />
  </section>
</template>

<style>
.manager { position:absolute; inset:0; display:flex; flex-direction:column; container-type:inline-size;
  background:var(--canvas); font-size:14px; --rail-width:222px }
.manager > header { flex:none; height:72px; padding:0 26px; gap:24px; background:var(--paper); border-bottom:1px solid var(--line) }
.manager h1 { gap:14px; font-size:19px; font-weight:550; width:calc(var(--rail-width) - 26px); margin:0 }
.manager h1 svg { width:23px; height:23px; color:var(--accent) }
.manager-search { flex:1; max-width:680px; height:44px; border-radius:24px; padding:0 8px 0 18px; gap:14px; background:var(--soft); color:var(--muted) }
.manager-search:focus-within { box-shadow:0 0 0 2px var(--focus); background:var(--paper) }
.manager-search input { flex:1; height:100%; color:var(--ink) }
.manager .manager-body { display:flex; min-height:0; flex:1 }
.manager .rail { flex:none; width:var(--rail-width); padding:22px 0 20px; overflow:auto }
.manager .rail button { width:100%; height:44px; gap:14px; padding:0 20px 0 26px; text-align:left;
  border-radius:0 24px 24px 0; color:var(--secondary) }
.manager .rail button:hover { background:var(--hover) }
.manager .rail button.selected { background:var(--tint); color:var(--accent); font-weight:550 }
.manager .rail button:focus-visible { outline-offset:-2px }
.manager .rail hr { margin:12px 20px; border:0; border-top:1px solid var(--line) }
.manager .scroll-area { flex:1; min-width:0; overflow:auto; padding:24px clamp(20px,4cqw,58px) 48px; container-type:inline-size }
.manager .column { max-width:890px; margin:0 auto }
.manager .card { background:var(--paper); border:1px solid var(--line); border-radius:16px; overflow:hidden }
.manager h2 { margin:0; font-size:16px; font-weight:550; line-height:1.6 }
.manager .bar { min-height:40px; margin-bottom:14px; gap:10px; flex-wrap:wrap }
.manager .primary,.manager .plain,.manager .ico { border-radius:24px }
.manager .primary,.manager .plain { padding:9px 17px }
.manager .plain { color:var(--accent); font-weight:500 }
.manager .empty { display:grid; justify-items:center; gap:16px; padding:12vh 10px; color:var(--muted); text-align:center }
.manager .empty > svg { width:48px; height:48px; stroke-width:1.25; opacity:.68 }
@container (max-width:800px) {
  .manager > header { height:62px; gap:14px; padding:0 16px }
  .manager > header small { display:none }
  .manager h1 { width:auto; font-size:16px; gap:8px }
  .manager .manager-body { flex-direction:column }
  .manager .rail { display:flex; width:100%; padding:10px 14px 0; gap:4px; scrollbar-width:none }
  .manager .rail button { flex:none; width:auto; max-width:200px; border-radius:22px; padding:0 15px; height:36px; gap:8px; white-space:nowrap }
  .manager .rail hr { display:none }
  .manager .scroll-area { padding:16px }
}
</style>
