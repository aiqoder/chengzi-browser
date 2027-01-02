<script setup lang="ts">
import PluginIcon from '@/components/PluginIcon.vue'
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import {
  ArrowRight, BookMarked, ChevronRight, Download, History, Info, KeyRound, Minus, NotebookPen,
  Pin, PinOff, Plus, Puzzle, Search, Settings, Tv, X
} from 'lucide-vue-next'
import {
  act, active, barFolder, bookmarks, folderOf, folders, justAdded, keys,
  manage, marked, mod, navigate, popup, toast, type Popup
} from '@/stores/browser'
import { enabledExtensions, changeExtension, extensionBusy, runExtension } from '@/stores/extensions'
import PluginSettings from './PluginSettings.vue'
import DownloadsPanel from './DownloadsPanel.vue'
import SitePopup from './SitePopup.vue'
import TranslationPopup from './TranslationPopup.vue'
import QuickSites from './QuickSites.vue'
import UiCombobox from './ui/UiCombobox.vue'

const props = defineProps<{ kind: Popup }>()
const emit = defineEmits<{ find: []; create: [] }>()
const root = ref<HTMLElement>()
const main = ref<HTMLElement>()
const flyout = ref<HTMLElement>()
const sub = ref<'history' | 'bookmarks'>()
const position = ref<{ top: string; right?: string; left?: string }>({ right: '12px', top: '92px' })
const zoom = computed(() => active.value?.zoom ?? 100)
const site = marked.value
const name = ref(site?.title || '')
const folder = ref(site ? folderOf(site) : barFolder)
const plugin = computed(() => enabledExtensions.value.find(item => 'plugin-' + item.id === props.kind))
const anchor = document.querySelector<HTMLElement>(`[data-popup="${props.kind}"]`) ??
  (plugin.value ? document.querySelector<HTMLElement>('[data-popup="extensions"]') : null)
let hover: number | undefined
let trigger: HTMLElement | undefined

function dismiss() {
  popup.value = ''
  anchor?.focus({ preventScroll: true })
}
function save() {
  if (site) {
    site.title = name.value.trim() || site.title
    site.folder = folder.value.trim() || barFolder
  }
  dismiss()
}
function remove() {
  bookmarks.value = bookmarks.value.filter(row => row !== site)
  dismiss()
  toast('已移除书签')
}
function cancelHover() {
  clearTimeout(hover)
}
function openSub(kind: typeof sub.value, target?: HTMLElement, focus = false) {
  cancelHover()
  sub.value = kind
  trigger = target
  if (!kind || !target) return
  nextTick(() => {
    if (!flyout.value || !root.value) return
    const top = Math.min(target.getBoundingClientRect().top - 8, window.innerHeight - flyout.value.offsetHeight - 10)
    flyout.value.style.top = `${Math.max(8, top) - root.value.getBoundingClientRect().top}px`
    if (focus) flyout.value.querySelector<HTMLButtonElement>('button:enabled')?.focus()
  })
}
function over(event: MouseEvent) {
  const item = (event.target as HTMLElement).closest<HTMLElement>('.option, .zoom')
  if (!item) return
  clearTimeout(hover)
  const kind = item.dataset.sub as typeof sub.value
  if (kind !== sub.value) hover = window.setTimeout(() => openSub(kind, item), 140)
}
function keyboard(e: KeyboardEvent) {
  if (e.isComposing) return
  const target = e.target as HTMLElement
  if (sub.value && (e.key === 'Escape' || e.key === 'ArrowLeft')) {
    trigger?.focus()
    openSub(undefined)
  } else if (e.key === 'Escape') dismiss()
  else if (props.kind === 'star' || plugin.value) return
  else if (e.key === 'ArrowRight' && target.dataset.sub) openSub(target.dataset.sub as typeof sub.value, target, true)
  else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
    const panel = flyout.value?.contains(target) ? flyout.value : main.value
    if (panel === main.value) openSub(undefined)
    const items = Array.from(panel?.querySelectorAll<HTMLElement>('button:enabled') ?? [])
    const index = items.indexOf(target)
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? -1 :
      e.key === 'ArrowDown' ? index + 1 : index < 0 ? -1 : index - 1
    items.at(next % items.length)?.focus()
  } else return
  e.preventDefault()
  e.stopPropagation()
}
function outside(e: Event) {
  const target = e.target as Node
  if (root.value?.contains(target) || anchor?.contains(target)) return
  if (props.kind === 'star') save()
  else popup.value = ''
}
useEventListener(document, 'pointerdown', outside, true)
useEventListener(document, 'focusin', outside)
useEventListener(window, 'resize', () => { popup.value = '' })
useEventListener(window, 'blur', () => { popup.value = '' })
onMounted(() => {
  const rect = anchor?.getBoundingClientRect()
  if (rect) {
    const top = `${rect.bottom + 6}px`
    const left = Math.max(10, Math.min(rect.left - 5, window.innerWidth - (main.value?.offsetWidth ?? 0) - 10))
    position.value = props.kind === 'site' ? { left: `${left}px`, top }
      : { right: `${Math.max(10, window.innerWidth - rect.right)}px`, top }
  }
  const field = main.value?.querySelector('input')
  if (field) { field.focus(); field.select() }
  else main.value?.focus({ preventScroll: true })
})
onUnmounted(() => clearTimeout(hover))
</script>

<template>
  <div ref="root" class="popup-root" :style="position" @keydown="keyboard">
    <div ref="main" tabindex="-1" class="sheet" :class="kind" @mouseover="kind === 'menu' && over($event)"
      @scroll="openSub(undefined)">
      <template v-if="kind === 'menu'">
        <button class="row option" @click="emit('create')"><Plus />新建标签页<small>{{ mod }}T</small></button>
        <hr>
        <button class="row option" data-sub="history" :aria-expanded="sub === 'history'"
          @click="openSub('history', $event.currentTarget as HTMLElement, true)"><History />历史记录<ChevronRight /></button>
        <button class="row option" @click="manage('downloads')"><Download />下载记录<small>{{ keys.downloads }}</small></button>
        <button class="row option" @click="manage('extensions')"><Puzzle />插件</button>
        <button class="row option" @click="navigate('chengzi://mytv', true)"><Tv />橙子播放器</button>
        <button class="row option" data-sub="bookmarks" :aria-expanded="sub === 'bookmarks'"
          @click="openSub('bookmarks', $event.currentTarget as HTMLElement, true)"><BookMarked />书签和列表<ChevronRight /></button>
        <button class="row option" @click="manage('settings', 'passwords')"><KeyRound />密码管理</button>
        <button class="row option" @click="manage('notes')"><NotebookPen />阅读笔记</button>
        <hr>
        <div v-if="!active?.locked" class="row zoom">
          缩放<span class="spacer" />
          <button class="ico" title="缩小" :disabled="!active?.url || zoom <= 25" @click="act({ type: 'zoom', delta: -1 })"><Minus /></button>
          <button class="percent" title="重置缩放" :disabled="!active?.url" @click="act({ type: 'zoom', delta: 0 })">{{ zoom }}%</button>
          <button class="ico" title="放大" :disabled="!active?.url || zoom >= 500" @click="act({ type: 'zoom', delta: 1 })"><Plus /></button>
        </div>
        <button v-if="!active?.locked" class="row option" @click="emit('find')"><Search />查找<small>{{ mod }}F</small></button>
        <hr>
        <button class="row option" @click="manage('settings')"><Settings />设置<small>{{ mod }},</small></button>
        <button class="row option" @click="manage('settings', 'about')"><Info />关于橙子浏览器</button>
      </template>
      <form v-else-if="kind === 'star'" class="stack" @submit.prevent="save">
        <strong>{{ justAdded ? '已添加书签' : '编辑书签' }}</strong>
        <label>名称<input v-model="name" maxlength="512" class="field"></label>
        <label>文件夹<UiCombobox v-model="folder" :options="folders" :maxlength="64"
          placeholder="选择或输入新文件夹" aria-label="文件夹" /></label>
        <div class="row">
          <button class="plain" type="button" @click="remove">移除</button><span class="spacer" />
          <button class="primary">完成</button>
        </div>
      </form>
      <template v-else-if="kind === 'downloads'">
        <div class="row heading"><strong>最近的下载记录</strong><span class="spacer" />
          <button class="ico" title="关闭" @click="dismiss"><X /></button>
        </div>
        <DownloadsPanel compact />
        <button class="row option all" @click="manage('downloads')">显示所有下载记录<ArrowRight /></button>
      </template>
      <template v-else-if="plugin">
        <div class="row heading">
          <PluginIcon :icon="plugin.icon" :size="24" />
          <div class="spacer identity">
            <strong class="clip">{{ plugin.name }}</strong>
            <small class="clip">{{ plugin.id }} · v{{ plugin.version }}</small>
          </div>
          <button class="ico" title="关闭" @click="dismiss"><X /></button>
        </div>
        <PluginSettings :item="plugin" @saved="dismiss" />
        <button v-if="plugin.hasPopup" class="row option all" :disabled="extensionBusy" @click="runExtension(plugin)">
          打开插件<ArrowRight />
        </button>
      </template>
      <template v-else-if="kind === 'extensions'">
        <div class="row heading"><strong>插件</strong><span class="spacer" />
          <button class="ico" title="关闭" @click="dismiss"><X /></button>
        </div>
        <div v-if="!enabledExtensions.length" class="caption">当前网页没有匹配的已启用插件</div>
        <div v-for="item in enabledExtensions" :key="item.id" class="row">
          <button class="row option" :title="item.name" :disabled="(!item.hasPopup && !item.settings) || extensionBusy"
            @click="item.hasPopup ? runExtension(item) : popup = `plugin-${item.id}`">
            <PluginIcon :icon="item.icon" />
            <span class="clip">{{ item.name }}</span><small v-if="!item.hasPopup">自动运行</small>
          </button>
          <button v-if="item.settings" class="ico" :title="item.name + '设置'" :disabled="extensionBusy"
            @click="popup = `plugin-${item.id}`"><Settings /></button>
          <button v-if="item.settings || item.hasPopup" class="ico" :title="item.pinned ? '取消固定' : '固定到工具栏'" :disabled="extensionBusy"
            @click="changeExtension({ type: 'pin', id: item.id })">
            <PinOff v-if="item.pinned" /><Pin v-else />
          </button>
        </div>
        <hr>
        <button class="row option all" @click="manage('extensions')">管理插件<ArrowRight /></button>
      </template>
      <SitePopup v-else-if="kind === 'site'" @dismiss="dismiss" />
      <TranslationPopup v-else-if="kind === 'translation'" />
      <QuickSites v-else-if="kind === 'history' || kind === 'bookmarks'" :kind="kind" />
    </div>
    <div v-if="sub" ref="flyout" class="sheet flyout" @mouseenter="cancelHover">
      <QuickSites :kind="sub" />
    </div>
  </div>
</template>

<style scoped>
.popup-root { position:fixed; z-index:8; font-size:13px }
.sheet { --item-gap:13px; --icon-size:16px;
  width:324px; padding:7px; border:1px solid var(--line); background:var(--paper); border-radius:16px;
  max-height:calc(100vh - 108px); overflow:auto; overscroll-behavior:contain; outline:none;
  box-shadow:0 2px 6px #0002,0 12px 32px #0002; transform-origin:top right; animation:unfold .12s ease-out }
@keyframes unfold { from { opacity:0; transform:scale(.975) translateY(-3px) } }
.site { width:344px; transform-origin:top left }
.menu { width:294px }
.downloads { width:386px }
.star { width:340px; padding:22px }
.star strong,.heading strong { font-size:16px; font-weight:550 }
.star button,.ico { border-radius:24px }
.star .primary { padding-inline:24px }
.identity { min-width:0; display:grid; gap:2px; margin-left:10px }
.heading { padding:4px 8px 8px 12px }
.flyout { position:absolute; right:calc(100% - 3px); max-height:calc(100vh - 24px) }
.sheet :deep(.option),.zoom { width:100%; padding:0 13px; gap:var(--item-gap); height:36px; border-radius:8px; text-align:left }
.sheet :deep(.option:not(:disabled):hover),.option[aria-expanded=true],.percent:hover { background:var(--hover) }
.sheet :deep(.option:focus-visible) { background:var(--tint); outline:none }
.sheet :deep(.option small),.option[data-sub] svg:last-child { margin-left:auto; max-width:55% }
.sheet :deep(.option svg) { color:var(--secondary); width:var(--icon-size); height:var(--icon-size) }
.sheet :deep(hr) { border:0; border-top:1px solid var(--line); margin:6px -7px }
.sheet :deep(.caption) { font-size:12px; color:var(--muted); padding:8px 13px }
.zoom { gap:4px; height:40px; padding:0 6px 0 calc(13px + var(--icon-size) + var(--item-gap)) }
.percent { min-width:52px; height:30px; font-variant-numeric:tabular-nums; border-radius:16px }
.all { color:var(--accent); margin-top:6px; justify-content:space-between }
</style>
