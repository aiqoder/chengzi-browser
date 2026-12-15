<script setup lang="ts">
import { computed, nextTick, onDeactivated, ref, watch } from 'vue'
import {
  BookMarked, Copy, EllipsisVertical, ExternalLink, Folder, Globe2, History,
  Plus, RotateCcw, Search, Trash2, X
} from 'lucide-vue-next'
import type { Site } from '../../../shared/types'
import {
  act, barFolder, bookmarkDialog, copy, currentProfile, folderOf, folders, history, myBookmarks,
  myHistory, navigate, profile, profileName, state, toast
} from '@/stores/browser'
import { dayGroups, timeOf } from '@/lib/dayGroups'
import BookmarkMenu from './BookmarkMenu.vue'

const props = defineProps<{ page: 'bookmarks' | 'history'; query: string }>()
const emit = defineEmits<{ clear: [] }>()
const isHistory = computed(() => props.page === 'history')
const folder = ref('')
const closed = ref(false)
const selected = ref(new Set<Site>())
const scroll = ref<HTMLElement>()
const menu = ref<HTMLElement>()
const target = ref<Site>()
const modal = ref<HTMLDialogElement>()
const operation = ref<'remove' | 'clear'>('remove')
const allProfiles = ref(false)
const error = ref('')
const bookmarkMenu = ref<{
  target: { kind: 'site'; site: Site } | { kind: 'folder'; folder: string } | { kind: 'blank'; folder: string }
  x: number
  y: number
  align: 'left' | 'right'
} | null>(null)
const keyword = computed(() => props.query.trim().toLowerCase())
const heading = computed(() => keyword.value ? '搜索结果' : isHistory.value ?
  closed.value ? '最近关闭的标签页' : '浏览记录' : folder.value || '所有书签')
const match = (s: { title: string; url: string }) => `${s.title} ${s.url}`.toLowerCase().includes(keyword.value)
const filtered = computed(() => {
  const sites = isHistory.value ? myHistory.value : myBookmarks.value
  return sites.filter(s => keyword.value ? match(s) : !folder.value || folderOf(s) === folder.value)
})
const recentlyClosed = computed(() => state.value.closed?.filter(match) ?? [])
const groups = computed(() => isHistory.value ? dayGroups(filtered.value) : [{ title: '', rows: filtered.value }])
const host = (s: Site) => URL.parse(s.url)?.hostname ?? s.url
onDeactivated(() => {
  modal.value?.close()
  bookmarkMenu.value = null
  if (menu.value?.matches(':popover-open')) menu.value.hidePopover()
})
watch([keyword, folder, closed], () => {
  selected.value.clear()
  bookmarkMenu.value = null
  scroll.value?.scrollTo(0, 0)
})
watch(folders, items => { if (!items.includes(folder.value)) folder.value = '' })
watch(filtered, rows => {
  const visible = new Set(rows)
  for (const item of selected.value) if (!visible.has(item)) selected.value.delete(item)
})
function choose(value = '', recent = false) {
  folder.value = value
  closed.value = recent
  emit('clear')
}
async function more(event: MouseEvent, site: Site) {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const context = event.type === 'contextmenu'
  if (!isHistory.value) {
    bookmarkMenu.value = {
      target: { kind: 'site', site },
      x: context ? event.clientX : rect.right,
      y: context ? event.clientY : rect.bottom,
      align: context ? 'left' : 'right'
    }
    return
  }
  target.value = site
  await nextTick()
  const el = menu.value
  if (!el) return
  el.showPopover()
  const x = event.type === 'contextmenu' ? event.clientX : rect.right - el.offsetWidth
  const y = event.type === 'contextmenu' ? event.clientY : rect.bottom
  el.style.left = `${Math.max(8, Math.min(x, innerWidth - el.offsetWidth - 8))}px`
  el.style.top = `${Math.min(y, innerHeight - el.offsetHeight - 8)}px`
  el.querySelector('button')?.focus()
}
function openFolderMenu(event: MouseEvent, name: string) {
  bookmarkMenu.value = {
    target: { kind: 'folder', folder: name },
    x: event.clientX,
    y: event.clientY,
    align: 'left'
  }
}
function openScrollMenu(event: MouseEvent) {
  bookmarkMenu.value = null
  if (isHistory.value) return
  // 书签页空白处与书签栏一致，支持直接粘贴和添加。
  bookmarkMenu.value = {
    target: { kind: 'blank', folder: folder.value || barFolder },
    x: event.clientX,
    y: event.clientY,
    align: 'left'
  }
  if (menu.value?.matches(':popover-open')) menu.value.hidePopover()
}
function onScroll() {
  bookmarkMenu.value = null
  if (menu.value?.matches(':popover-open')) menu.value.hidePopover()
}
function show(action: typeof operation.value, site?: Site) {
  menu.value?.hidePopover()
  target.value = site
  operation.value = action
  allProfiles.value = false
  error.value = ''
  nextTick(() => modal.value?.showModal())
}
function removeSelected() {
  if (isHistory.value) show('remove')
  else bookmarkDialog.value = { kind: 'remove-sites', sites: [...selected.value] }
}
function addBookmark() {
  bookmarkDialog.value = { kind: 'edit', folder: folder.value || barFolder }
}
async function confirm() {
  if (operation.value === 'clear') {
    if (!profile.value) return
    const id = allProfiles.value ? undefined : profile.value
    if (!await act({ type: 'clear-history', profile: id })) { error.value = '清除失败，请重试'; return }
    history.value = id ? history.value.filter(s => s.profile !== id) : []
  } else {
    const removing = target.value ? new Set([target.value]) : selected.value
    history.value = history.value.filter(s => !removing.has(s))
  }
  selected.value.clear()
  modal.value?.close()
  toast('已删除历史记录')
}
</script>

<template>
  <div class="manager-body">
    <nav v-if="isHistory" class="rail">
      <button class="row" :class="{ selected: !closed }" @click="choose()"><History />浏览记录</button>
      <button class="row" :class="{ selected: closed }" @click="choose('', true)"><RotateCcw />最近关闭</button>
      <hr>
      <button class="row" :disabled="currentProfile?.private || (!history.length && !state.closed?.length)" @click="show('clear')">
        <Trash2 />清除历史记录
      </button>
    </nav>
    <nav v-else class="rail">
      <button class="row" :class="{ selected: !folder || keyword }" @click="choose()"><BookMarked />所有书签</button>
      <button v-for="item in folders" :key="item" class="row" :class="{ selected: folder === item && !keyword }"
        @click="choose(item)" @contextmenu.prevent="openFolderMenu($event, item)">
        <Folder /><span class="clip">{{ item }}</span></button>
    </nav>
    <div ref="scroll" class="scroll-area" @scroll="onScroll" @contextmenu.prevent="openScrollMenu">
      <div class="column">
        <div class="row bar">
          <input v-if="!closed && filtered.length" type="checkbox" aria-label="全选当前结果"
            :indeterminate="!!selected.size && selected.size < filtered.length" :checked="selected.size === filtered.length"
            @change="selected = selected.size === filtered.length ? new Set() : new Set(filtered)">
          <template v-if="selected.size">
            <strong>已选择 {{ selected.size }} 项</strong><span class="spacer" />
            <button class="row plain" @click="removeSelected"><Trash2 />删除</button>
            <button class="ico" title="取消选择" @click="selected.clear()"><X /></button>
          </template>
          <template v-else>
            <h2 class="clip">{{ heading }}</h2><small>{{ closed ? recentlyClosed.length : filtered.length }} 项</small>
            <span class="spacer" />
            <button v-if="!isHistory" class="row primary" @click="addBookmark"><Plus />添加书签</button>
          </template>
        </div>
        <p v-if="currentProfile?.private" class="muted">{{ isHistory ? '隐私空间不记录浏览历史。' : '隐私书签会在关闭窗口后清除。' }}</p>
        <div v-if="!(closed ? recentlyClosed.length : filtered.length)" class="empty">
          <Search v-if="keyword" /><History v-else-if="isHistory" /><BookMarked v-else />
          {{ keyword ? '没有匹配的记录' : closed ? '没有最近关闭的标签页' : isHistory ? '暂无浏览记录' : '这里还没有书签' }}
          <button v-if="keyword" class="plain" @click="emit('clear')">清空搜索</button>
        </div>
        <div v-else-if="closed" class="card">
          <button v-for="tab in recentlyClosed" :key="tab.id" class="row entry" :title="tab.url"
            @click="act({ type: 'restore-tab', id: tab.id })">
            <Globe2 /><span class="clip">{{ tab.title }}</span><span class="spacer" /><RotateCcw />恢复
          </button>
        </div>
        <template v-else>
          <section v-for="group in groups" :key="group.title" class="card">
            <h3 v-if="group.title">{{ group.title }}</h3>
            <div v-for="site in group.rows" :key="site.url" class="row entry" :class="{ checked: selected.has(site) }"
              @contextmenu.prevent.stop="more($event, site)">
              <input v-model="selected" :value="site" type="checkbox" :aria-label="`选择 ${site.title}`">
              <small v-if="isHistory">{{ timeOf(site.time) }}</small>
              <button class="row link" :title="site.url" @click="navigate(site.url, true, false)" @click.middle="navigate(site.url, true, false)">
                <Globe2 /><span class="clip">{{ site.title }}</span><small class="clip">{{ host(site) }}</small>
              </button>
              <small v-if="!isHistory && !folder" class="clip location">{{ folderOf(site) }}</small>
              <button class="ico" :aria-label="`${site.title} 的更多操作`" @click="more($event, site)"><EllipsisVertical /></button>
            </div>
          </section>
        </template>
      </div>
    </div>
    <div ref="menu" popover="auto" class="actions" @click="menu?.hidePopover()">
      <template v-if="target">
        <button class="row" @click="navigate(target.url, true, false)"><ExternalLink />在新标签页中打开</button>
        <button class="row" @click="copy(target.url)"><Copy />复制网址</button>
        <button class="row" @click="show('remove', target)"><Trash2 />从历史记录中移除</button>
      </template>
    </div>
    <dialog ref="modal">
      <form class="stack" @submit.prevent="confirm">
        <template v-if="operation === 'clear'">
          <h2>清除历史记录？</h2>
          <label>清除范围<select v-model="allProfiles" class="field">
            <option :value="false">当前空间 · {{ profileName }}</option><option :value="true">所有空间</option>
          </select></label>
          <span>将清除{{ allProfiles ? '所有空间' : '当前空间' }}的浏览记录和最近关闭的标签页，无法撤销。</span>
        </template>
        <template v-else>
          <h2>删除 {{ target ? 1 : selected.size }} 条历史记录？</h2>
          <span v-if="target" class="clip">{{ target.title }}</span>
        </template>
        <span v-if="error" class="failure" role="alert">{{ error }}</span>
        <div class="row">
          <span class="spacer" /><button class="plain" type="button" @click="modal?.close()">取消</button>
          <button class="primary">{{ operation === 'clear' ? '确认清除' : '删除' }}</button>
        </div>
      </form>
    </dialog>
    <BookmarkMenu v-if="bookmarkMenu" :key="`${bookmarkMenu.target.kind}:${bookmarkMenu.x}:${bookmarkMenu.y}`"
      :target="bookmarkMenu.target" :x="bookmarkMenu.x" :y="bookmarkMenu.y" :align="bookmarkMenu.align"
      :show-manager="false" @close="bookmarkMenu = null" />
  </div>
</template>

<style scoped>
.bar { padding-left:19px }
.card { padding:7px 0; margin-bottom:18px }
h3 { font-size:14px; font-weight:550; margin:0; padding:14px 18px }
input[type=checkbox] { margin:0; flex:none; width:16px; height:16px; accent-color:var(--solid); cursor:pointer }
.entry { padding:0 12px 0 18px; width:100%; gap:18px; height:48px }
.entry:hover,.actions button:hover { background:var(--soft) }
.checked,.checked:hover { background:var(--tint) }
.link { flex:1; text-align:left; height:100%; gap:12px }
.link:hover span { text-decoration:underline }
.link small { max-width:36% }
.link svg,.entry small { color:var(--muted); font-variant-numeric:tabular-nums }
.location { max-width:18% }
.actions,dialog { border:1px solid var(--line); border-radius:16px; color:var(--ink); background:var(--paper); box-shadow:var(--shadow) }
.actions { position:fixed; inset:auto; margin:0; width:220px; padding:6px }
.actions button { gap:12px; padding:10px 12px; width:100%; border-radius:10px; font-size:13px }
dialog { width:420px; padding:24px; line-height:1.6 }
dialog::backdrop { background:var(--ec-overlay) }
dialog .stack { grid-template-columns:minmax(0,1fr) }
@container (max-width:580px) {
  .entry { gap:10px }
  .link small,.location { display:none }
}
</style>
