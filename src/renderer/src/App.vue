<script setup lang="ts">
import PluginIcon from '@/components/PluginIcon.vue'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useResizeObserver, useWindowSize } from '@vueuse/core'
import {
  ArrowLeft, ArrowRight, BookMarked, ChevronDown, ChevronUp, Code, Download, EllipsisVertical, Globe2, History,
  House, LoaderCircle, LockKeyhole, SlidersHorizontal, NotebookPen, Plus, Puzzle, RotateCw, SquareDashedMousePointer, Search, Settings, Star, TriangleAlert, VolumeX, X
} from 'lucide-vue-next'
import { droppedAddress, isTemporaryPage } from '../../shared/addresses'
import { internalPage } from '../../shared/browser-extra'
import { canPickElements, type ElementSelection } from '../../shared/element-selection'
import type { Shortcut, Site } from '../../shared/types'
import {
  act, active, address as resolveAddress, api, bookmark, bookmarkDialog, cleanError, dialog, downloads, engine, faviconOf, mac,
  marked, mod, model, navigate, barFolder, folderOf, internalAddress, internalPages, keys, manage, myBookmarks, myHistory,
  notice, panel, popup, record, saved, chatBadge, taskBadge, markCompleted, showBookmarkBar, showHome, state, toast, togglePopup
} from '@/stores/browser'
import { extensions, changeExtension, enabledExtensions, runExtension, extensionBusy } from '@/stores/extensions'
import { collectDomains, matchDomains } from '@/lib/omniDomains'
import { useThemeStore } from '@/stores/themeStore'
import LockedTab from '@/components/LockedTab.vue'
import ChatPanel from '@/components/ChatPanel.vue'
import Home from '@/components/Home.vue'
import Library from '@/components/Library.vue'
import TranslationButton from '@/components/TranslationButton.vue'
import ToolbarPopup from '@/components/ToolbarPopup.vue'
import TabGroupLabel from '@/components/TabGroupLabel.vue'
import TabMenu from '@/components/TabMenu.vue'
import BookmarkMenu from '@/components/BookmarkMenu.vue'
import BookmarkDialogs from '@/components/BookmarkDialogs.vue'
import HttpAuthDialog from '@/components/HttpAuthDialog.vue'
import Manager from '@/components/Manager.vue'
import FeedbackHost from '@/components/ui/FeedbackHost.vue'
import TooltipLayer from '@/components/ui/TooltipLayer.vue'
import { useAssistantView } from './assistantView'
import orange from '@/assets/orange.svg'

useThemeStore()
const address = ref<HTMLInputElement>()
const url = ref('')
const editing = ref(false)
const locationText = computed(() => internalAddress.value || active.value?.url || '')
const pageIcons = { bookmarks: BookMarked, history: History, downloads: Download, extensions: Puzzle, notes: NotebookPen, settings: Settings }
const pinnedExtensions = computed(() => enabledExtensions.value.filter(item => item.pinned && (item.settings || item.hasPopup)))
const pinned = computed(() => myBookmarks.value.filter(s => folderOf(s) === barFolder))
const managementTabs = computed(() => state.value.tabs.filter(tab => tab.page))
const managers = ref<InstanceType<typeof Manager>[]>([])
const viewport = ref<HTMLElement>()
const tabs = ref<HTMLElement>()
const assistant = ref<InstanceType<typeof ChatPanel>>()
const picking = ref(false)
const canPickElement = computed(() => !!active.value && canPickElements(active.value.url))
async function togglePicker(target?: ElementSelection) {
  const tab = active.value
  if (!tab) return
  if (target && (tab.id !== target.tabId || tab.documentId !== target.documentId || tab.url !== target.url)) {
    return toast('请切回选区所在的网页')
  }
  try {
    if (picking.value) {
      await api.pickBlock(null)
      return
    }
    picking.value = true
    // 等助手移出选区后再开始选取。
    await nextTick()
    const existing = target?.regions.map(({ number, selectionId }) => ({ number, selectionId }))
    const block = await api.pickBlock(tab.id, existing)
    if (block && active.value?.id === block.tabId) assistant.value?.selectElements(block, target)
  } catch (error) { toast(cleanError(error)) }
  finally { picking.value = false }
}
const finder = ref<HTMLInputElement>()
const finding = ref(false)
const query = ref('')
const matches = ref({ index: 0, count: 0 })
const { width, height } = useWindowSize()
const defaultWidth = 452
const preferred = saved('panelWidth', defaultWidth)
const clampWidth = (size: number) => Math.min(Math.max(size, 334), Math.floor(width.value * .49))
const panelWidth = computed(() => clampWidth(preferred.value))
const panelHeight = computed(() => Math.min(800, Math.round(height.value * .76)))
const panelPosition = ref<{ right: number; top: number }>()
const panelRight = computed(() => Math.max(12, Math.min(panelPosition.value?.right ?? 12, width.value - panelWidth.value - 12)))
const panelTop = computed(() => {
  const space = height.value - panelHeight.value
  return Math.max(12, Math.min(panelPosition.value?.top ?? space / 2, space - 12))
})
const drag = ref<{ id: number; x: number; y: number }>()
// 选区模式立即让出网页。
const panelOpen = computed(() => !!panel.value && !picking.value)
const panelHost = useAssistantView()
const panelFrame = ref<HTMLElement>()
const panelRect = computed(() => ({
  x: Math.round(width.value - panelRight.value - panelWidth.value), y: Math.round(panelTop.value),
  width: panelWidth.value, height: panelHeight.value
}))
const panelReady = panelOpen
const inlineStyle = computed(() => {
  const box = panelRect.value
  const origin = panelHost ? box : { x: 0, y: 0 }
  return {
    width: box.width + 'px', height: box.height + 'px',
    left: (box.x - origin.x) + 'px', top: (box.y - origin.y) + 'px'
  }
})
const resizeOrigin = ref({ x: 0, width: 0 })
const resizing = ref(false)
const broken = ref<Record<string, string>>({})
const downloading = computed(() => downloads.value.filter(d => ['paused', 'progressing'].includes(d.status)).length)
const backdrop = ref('')
const covered = ref(false)
const tabMenu = ref<{ id: string; x: number; y: number } | null>(null)
const menuTab = computed(() => tabMenu.value ? state.value.tabs.find(t => t.id === tabMenu.value!.id) : undefined)
const menuIndex = computed(() => menuTab.value ? state.value.tabs.indexOf(menuTab.value) : 0)
const bookmarkMenu = ref<{
  target: { kind: 'site'; site: Site } | { kind: 'blank'; folder: string }
  x: number
  y: number
} | null>(null)
const suggestionIndex = ref(-1)
const suggestionsHidden = ref(false)
const domains = computed(() => collectDomains([...myHistory.value, ...myBookmarks.value]))
const completion = ref<{ typed: string; target: string }>()
const addressQuery = computed(() => completion.value?.typed ?? url.value)
const matchingDomains = computed(() => matchDomains(domains.value, addressQuery.value))
interface OmniSuggestion {
  id: string
  kind: 'open' | 'search' | 'site'
  title: string
  detail: string
  url?: string
  favicon?: string
}
const suggestions = computed<OmniSuggestion[]>(() => {
  if (!editing.value || suggestionsHidden.value) return []
  const raw = addressQuery.value.trim()
  if (!raw || /^chengzi:/i.test(raw)) return []
  const keyword = raw.toLowerCase()
  const items: OmniSuggestion[] = []
  const seen = new Map<string, OmniSuggestion>()
  for (const domain of matchingDomains.value.slice(0, 4)) {
    const item: OmniSuggestion = {
      id: domain.url, kind: 'site', title: domain.title, detail: domain.url, url: domain.url, favicon: faviconOf(domain)
    }
    items.push(item)
    seen.set(domain.url, item)
  }
  const direct = resolveAddress(raw, false)
  if (direct && !seen.has(direct)) items.push({ id: 'open', kind: 'open', title: raw, detail: direct, url: direct })
  else if (!direct) items.push({ id: 'search', kind: 'search', title: raw, detail: `使用 ${engine.value} 搜索` })
  for (const site of [...myBookmarks.value, ...myHistory.value]) {
    const prior = seen.get(site.url)
    if (prior) {
      if (!prior.favicon && site.favicon) prior.favicon = site.favicon
      continue
    }
    if (items.length >= 8) break
    if (!`${site.title} ${site.url}`.toLowerCase().includes(keyword)) continue
    const item: OmniSuggestion = {
      id: site.url, kind: 'site', title: site.title || site.url, detail: site.url, url: site.url, favicon: faviconOf(site)
    }
    seen.set(site.url, item)
    items.push(item)
  }
  return items
})
const suggesting = computed(() => suggestions.value.length > 0)
const menuOpen = computed(() => !!popup.value || !!tabMenu.value || !!bookmarkMenu.value || !!bookmarkDialog.value || suggesting.value)
if (panelHost) {
  // 菜单和对话框在外壳中渲染，暂时让出层级，保留助手状态和网页焦点。
  watch(() => panelOpen.value && !menuOpen.value && !dialog.value && !state.value.httpAuth ? panelRect.value : null,
    rect => api.panelBounds(rect))
}
const collapsed = ref(new Set<string>())
const groups = computed(() => new Map(state.value.groups.map(g => [g.id, g])))
watch(groups, value => {
  for (const id of collapsed.value) if (!value.has(id)) collapsed.value.delete(id)
})
watch(() => active.value?.id, () => {
  if (active.value?.groupId) collapsed.value.delete(active.value.groupId)
})
function toggleGroup(id: string) {
  if (!collapsed.value.delete(id)) collapsed.value.add(id)
}
let dragged = ''

function showTabMenu(event: MouseEvent, id: string) {
  dialog.value = ''
  popup.value = ''
  bookmarkMenu.value = null
  tabMenu.value = { id, x: event.clientX, y: event.clientY }
}
function showBookmarkMenu(event: MouseEvent, site?: Site) {
  dialog.value = ''
  popup.value = ''
  tabMenu.value = null
  bookmarkMenu.value = {
    target: site ? { kind: 'site', site } : { kind: 'blank', folder: barFolder },
    x: event.clientX,
    y: event.clientY
  }
}
function startDrag(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0 || resizing.value || !panelFrame.value) return
  panelFrame.value.setPointerCapture(event.pointerId)
  drag.value = { id: event.pointerId, x: event.screenX + panelRight.value, y: event.screenY - panelTop.value }
}
function movePanel(event: PointerEvent) {
  if (drag.value?.id !== event.pointerId) return
  panelPosition.value = { right: drag.value.x - event.screenX, top: event.screenY - drag.value.y }
}
function startResize(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0 || drag.value) return
  const handle = event.currentTarget as HTMLElement
  handle.setPointerCapture(event.pointerId)
  resizeOrigin.value = { x: event.screenX, width: panelWidth.value }
  resizing.value = true
}
function resize(event: PointerEvent) {
  if (!resizing.value) return
  const size = resizeOrigin.value.width + resizeOrigin.value.x - event.screenX
  preferred.value = clampWidth(Math.min(width.value - panelRight.value - 12, size))
}
function measure() {
  const rect = viewport.value?.getBoundingClientRect()
  if (!rect || dialog.value || bookmarkDialog.value || covered.value || !active.value?.url || active.value.error) {
    api.bounds(null)
    return
  }
  const { x, y, width, height } = rect
  api.bounds({ x, y, width, height })
}
useResizeObserver(viewport, measure)
watch([dialog, bookmarkDialog, finding, active, covered, showBookmarkBar], measure, { flush: 'post' })
/**
 * CSS 无法盖在 WebContentsView 之上，工具栏浮层和右键菜单都可能
 * 遮住页面区域，所以先截一帧再撤下原生视图，从菜单和弹窗后面看仍然是同一张页面。
 */
watch([() => menuOpen.value || (!panelHost && panelOpen.value),
  () => active.value?.id, () => active.value?.url, () => active.value?.error, () => active.value?.locked], async ([open], _, cleanup) => {
  backdrop.value = ''
  const tab = active.value
  if (!open || !tab?.url || tab.error || tab.locked) {
    covered.value = false
    return
  }
  let cancelled = false
  const fallback = window.setTimeout(() => { covered.value = true }, 250)
  cleanup(() => { cancelled = true; clearTimeout(fallback) })
  try {
    const src = await api.preview(tab.id)
    if (src && !cancelled) {
      const image = new Image()
      image.src = src
      await image.decode()
      if (!cancelled) backdrop.value = src
    }
  } catch { /* A navigation may have discarded the frame. */ }
  clearTimeout(fallback)
  if (!cancelled) covered.value = true
})
watch(locationText, value => { if (!editing.value) url.value = value })
watch(editing, () => {
  suggestionIndex.value = -1
  completion.value = undefined
})
// 打开浮层/对话框时收起标签菜单，避免两层菜单叠在一起。
watch([dialog, () => !!popup.value], ([d, p]) => {
  if (d || p) { tabMenu.value = null; bookmarkMenu.value = null }
})
watch(downloads, (next, previous) => {
  for (const d of next) {
    const prior = previous.find(item => item.id === d.id)
    if (!prior || prior.status === d.status) continue
    if (d.status === 'completed') toast(`下载完成 · ${d.name}`)
    if (d.status === 'interrupted') toast(`下载中断 · ${d.name}`)
  }
})
watch([() => state.value.active, () => active.value?.locked], () => {
  finding.value = false
  editing.value = false
  url.value = locationText.value
  nextTick(() => tabs.value?.querySelector('.current')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
})
async function openDropped(event: DragEvent) {
  const files = Array.from(event.dataTransfer?.files ?? [])
  if (!files.length) return
  event.preventDefault()
  const addresses = files.map(file => droppedAddress(api.droppedPath(file))).filter(url => !!url)
  if (!addresses.length) return toast('不支持此文件类型')
  for (const url of addresses) await act({ type: 'open', url })
}
function addressInput(event: Event) {
  const input = event.target as HTMLInputElement
  const change = event as InputEvent
  if (change.isComposing) return
  suggestionsHidden.value = false
  suggestionIndex.value = -1
  completion.value = undefined
  const typed = input.value
  if (change.inputType !== 'insertText' || input.selectionStart !== typed.length || input.selectionEnd !== typed.length) return
  const best = matchingDomains.value[0]
  if (!best) return
  suggestionIndex.value = 0
  completion.value = { typed, target: best.url }
  if (best.text === typed) return
  url.value = input.value = best.text
  input.setSelectionRange(typed.length, best.text.length)
}
function submit() {
  const chosen = suggestionIndex.value >= 0 ? suggestions.value[suggestionIndex.value] : undefined
  const fallback = completion.value?.target ?? url.value
  const value = (chosen?.kind === 'search' ? addressQuery.value : chosen?.url ?? fallback).trim()
  suggestionIndex.value = -1
  address.value?.blur()
  if (!value) return
  const normalized = value.toLowerCase().replace(/\/+$/, '')
  if (normalized === internalPages.newtab) return active.value?.url || active.value?.page ? void create() : focusAddress()
  const target = internalPage(normalized)
  if (target) return manage(target.page, target.section)
  navigate(value)
}
function pickSuggestion(index: number) {
  suggestionIndex.value = index
  submit()
}
function addressKey(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  if (!suggesting.value) return
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  event.preventDefault()
  const count = suggestions.value.length
  const current = suggestionIndex.value
  const next = current < 0
    ? event.key === 'ArrowDown' ? 0 : count - 1
    : (current + (event.key === 'ArrowDown' ? 1 : -1) + count) % count
  suggestionIndex.value = next
  nextTick(() => document.getElementById(`omni-${next}`)?.scrollIntoView({ block: 'nearest' }))
}
function addressEscape(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  if (completion.value && url.value !== completion.value.typed) {
    url.value = completion.value.typed
    completion.value = undefined
    suggestionIndex.value = -1
    return
  }
  suggestionsHidden.value = true
  suggestionIndex.value = -1
  address.value?.blur()
}
function focusAddress() {
  if (active.value?.locked) { void create(); return }
  dialog.value = ''
  popup.value = ''
  nextTick(() => { address.value?.focus(); address.value?.select() })
}
async function create() {
  dialog.value = ''
  popup.value = ''
  if (await act({ type: 'open' })) nextTick(() => address.value?.focus())
}
function showFind(text?: string) {
  if (active.value?.locked) return toast('AI 正在操作此页')
  dialog.value = ''
  popup.value = ''
  if (active.value?.page && text === undefined) return managers.value[0]?.focusSearch()
  if (!active.value?.url || active.value.error) return toast('请先打开网页')
  finding.value = true
  if (text !== undefined) query.value = text
  if (query.value) find()
  nextTick(() => { finder.value?.focus(); finder.value?.select() })
}
function find(next = false, backwards = false) {
  void act({ type: 'find', text: query.value, next, backwards })
}
function closeFind() {
  finding.value = false
  void act({ type: 'find', text: '' })
}
function togglePanel() {
  popup.value = ''
  panel.value = panel.value ? '' : 'chat'
}
function shortcut(key: Shortcut) {
  const tab = active.value
  if (!tab) return
  if (state.value.httpAuth) {
    if (key === 'close') void act({ type: 'http-auth', requestId: state.value.httpAuth.requestId })
    return
  }
  if (dialog.value && key === 'close') { dialog.value = ''; return }
  if (key === 'menu') return togglePopup('menu')
  if (key !== 'bookmark') popup.value = ''
  dialog.value = ''
  switch (key) {
    case 'new': return void create()
    case 'close': return void act({ type: 'close', id: tab.id })
    case 'address': return focusAddress()
    case 'find': return showFind()
    case 'settings':
    case 'bookmarks':
    case 'downloads':
    case 'history': return manage(key)
    case 'bookmarkBar': showBookmarkBar.value = !showBookmarkBar.value; return
    case 'bookmark': return bookmark()
    case 'chat': return togglePanel()
    case 'previous':
    case 'next': {
      const all = state.value.tabs
      const next = (all.indexOf(tab) + (key === 'next' ? 1 : -1) + all.length) % all.length
      return void act({ type: 'switch', id: all[next].id })
    }
    case 'zoomIn':
    case 'zoomOut':
    case 'zoomReset': return void act({ type: 'zoom', delta: key === 'zoomReset' ? 0 : key === 'zoomIn' ? 1 : -1 })
    default: void act({ type: key })
  }
}
const cleanup = [
  api.onExtensionsChanged(items => { extensions.value = items }),
  api.onSchedulesChanged(({ completed }) => {
    if (completed) markCompleted('tasks')
  }),
  api.onState(data => { state.value = data }),
  api.onVisit(record),
  api.onShortcut(shortcut),
  api.onFind(result => { matches.value = result })
]
onUnmounted(() => cleanup.forEach(fn => fn()))
onMounted(async () => {
  try {
    void changeExtension()
    state.value = await api.state()
    model.value = await api.settings()
  } catch { toast('浏览器初始化失败，请重新启动') }
})
</script>

<template>
  <main :class="{ resizing }" @dragover="($event.dataTransfer?.types.includes('Files')) && $event.preventDefault()" @drop="openDropped" @keydown.esc="picking && togglePicker()">
    <div class="tabstrip" :class="{ mac }">
      <div ref="tabs" class="tabs" @wheel="e => { if (tabs) tabs.scrollLeft += e.deltaY }">
        <template v-for="(tab, index) in state.tabs" :key="tab.id">
          <TabGroupLabel v-if="tab.groupId && state.tabs[index - 1]?.groupId !== tab.groupId"
            :group="groups.get(tab.groupId)!" :collapsed="collapsed.has(tab.groupId)" @toggle="toggleGroup" />
          <div v-show="!tab.groupId || !collapsed.has(tab.groupId)" class="tab"
            :class="{ grouped: tab.groupId, aiGroup: tab.groupId && groups.get(tab.groupId)?.ai, current: tab.id === state.active, locked: tab.locked, working: !!tab.activity }"
            :title="`${tab.locked ? 'AI 操作中 · 只读\n' : ''}${tab.title}${tab.muted ? '（已静音）' : ''}\n${tab.url}\n右键查看标签操作`" draggable="true"
            @contextmenu.prevent="showTabMenu($event, tab.id)"
            @dragstart="dragged = tab.id" @dragend="dragged = ''" @dragover.prevent
            @drop.prevent="dragged && act({ type: 'move', id: dragged, index })"
            @click.middle="!tab.locked && act({ type: 'close', id: tab.id })">
            <button class="tabLabel" @click="act({ type: 'switch', id: tab.id })">
              <LoaderCircle v-if="tab.loading" class="spin" />
              <component v-else-if="tab.page" :is="pageIcons[tab.page]" />
              <img v-else-if="!tab.url" :src="orange" alt="">
              <Code v-else-if="tab.url.startsWith('view-source:')" />
              <img v-else-if="tab.favicon && broken[tab.id] !== tab.favicon" :src="tab.favicon" alt=""
                referrerpolicy="no-referrer" @error="broken[tab.id] = tab.favicon">
              <Globe2 v-else />
              <span class="clip">{{ tab.title }}</span>
              <VolumeX v-if="tab.muted" class="silent" aria-label="已静音" />
            </button>
            <LockKeyhole v-if="tab.locked" class="lock" aria-label="AI 操作中，已锁定" />
            <button v-else class="close ico" title="关闭标签页" @click="act({ type: 'close', id: tab.id })"><X /></button>
          </div>
        </template>
      </div>
      <button class="ico new" :title="`新建标签页 ${mod}T`" @click="create"><Plus /></button>
      <div class="tab-drag" />
    </div>
    <nav class="row toolbar">
      <button class="ico" title="后退" :disabled="active?.locked || !active?.back" @click="act({ type: 'back' })"><ArrowLeft /></button>
      <button class="ico" title="前进" :disabled="active?.locked || !active?.forward" @click="act({ type: 'forward' })"><ArrowRight /></button>
      <button class="ico" :disabled="active?.locked" :title="active?.loading ? '停止' : '刷新'" @click="act({ type: active?.loading ? 'stop' : 'reload' })">
        <X v-if="active?.loading" /><RotateCw v-else />
      </button>
      <button v-if="showHome" class="ico" title="打开主页" @click="active?.url || active?.page ? create() : focusAddress()"><House /></button>
      <div class="omni">
        <form class="row omnibox" @submit.prevent="submit">
          <Search v-if="!active?.url || editing" />
          <Code v-else-if="active.url.startsWith('view-source:')" />
          <button v-else-if="state.siteOrigin" type="button" class="ico site-controls" data-popup="site"
            :class="{ insecure: state.siteOrigin.startsWith('http:') }" :aria-expanded="popup === 'site'"
            title="查看网站信息和权限" aria-label="网站信息和权限" @click="togglePopup('site')">
            <TriangleAlert v-if="state.siteOrigin.startsWith('http:')" /><SlidersHorizontal v-else />
          </button>
          <LockKeyhole v-else-if="active.url.startsWith('https:') && !active.error" />
          <TriangleAlert v-else />
          <input ref="address" :readonly="active?.locked" v-model="url" spellcheck="false" autocomplete="off" :title="url" placeholder="搜索或输入网址" aria-label="地址栏"
            role="combobox" aria-autocomplete="both" :aria-activedescendant="suggestionIndex >= 0 ? 'omni-' + suggestionIndex : undefined" :aria-controls="suggesting ? 'omni-list' : undefined" :aria-expanded="suggesting"
            @focus="editing = true; suggestionsHidden = false; address?.select()"
            @input="addressInput"
            @keydown="addressKey" @keydown.esc="addressEscape"
            @blur="editing = false; suggestionsHidden = false; url = locationText">
          <button v-if="active && canPickElement && !active.error && !active.locked" type="button"
            class="row element-picker" :aria-pressed="picking" :disabled="active.loading" @click="togglePicker()"
            :aria-label="picking ? '取消指定元素' : '指定元素'"
            :title="picking ? '取消指定元素 (Esc)' : '指定元素'">
            <SquareDashedMousePointer />
          </button>
          <TranslationButton v-if="!editing" />
          <button v-if="active?.url && !isTemporaryPage(active.url)" type="button" data-popup="star" class="ico" :class="{ marked: !!marked }"
            :aria-expanded="popup === 'star'" :title="`${marked ? '编辑书签' : '添加书签'} ${mod}D`" @click="bookmark">
            <Star :fill="marked ? 'currentColor' : 'none'" />
          </button>
        </form>
        <div v-if="suggesting" id="omni-list" class="suggestions" role="listbox" aria-label="地址栏建议">
          <button v-for="(item, index) in suggestions" :id="`omni-${index}`" :key="item.id" type="button"
            role="option" class="row option" :class="{ active: index === suggestionIndex }"
            :aria-selected="index === suggestionIndex" @mousedown.prevent @mousemove="suggestionIndex = index"
            @click="pickSuggestion(index)">
            <img v-if="item.favicon && broken[item.favicon] !== item.favicon" :src="item.favicon" alt=""
              referrerpolicy="no-referrer" @error="broken[item.favicon] = item.favicon">
            <Search v-else-if="item.kind === 'search'" />
            <Globe2 v-else />
            <span class="clip">{{ item.title }}</span>
            <small class="clip">{{ item.detail }}</small>
          </button>
        </div>
      </div>
      <div v-if="pinnedExtensions.length" class="row extension-buttons">
        <button v-for="item in pinnedExtensions" :key="item.id" class="ico" :title="item.name" :aria-label="item.name"
          :data-popup="item.settings ? 'plugin-' + item.id : undefined"
          :aria-expanded="item.settings ? popup === 'plugin-' + item.id : undefined"
          :disabled="extensionBusy" @click="item.settings ? togglePopup(`plugin-${item.id}`) : runExtension(item)">
          <PluginIcon :icon="item.icon" />
        </button>
      </div>
      <button class="ico" title="插件" data-popup="extensions" :aria-expanded="popup === 'extensions'" @click="togglePopup('extensions')"><Puzzle /></button>
      <button class="ico" title="书签" data-popup="bookmarks" :aria-expanded="popup === 'bookmarks'" @click="togglePopup('bookmarks')"><BookMarked /></button>
      <button class="ico" title="历史记录" data-popup="history" :aria-expanded="popup === 'history'" @click="togglePopup('history')"><History /></button>
      <button class="ico downloads" title="下载管理" data-popup="downloads" :aria-expanded="popup === 'downloads'" @click="togglePopup('downloads')">
        <Download /><small v-if="downloading">{{ downloading }}</small>
      </button>
      <span class="rule" />
      <button class="row ai-toggle" :aria-expanded="!!panel" :title="`橙子 AI ${keys.chat}`" @click="togglePanel">
        <img :src="orange" width="21" alt="">橙子 AI
        <i v-if="chatBadge || taskBadge" class="badge" role="status" aria-label="有新结果" />
      </button>
      <button class="ico" title="菜单与设置" data-popup="menu" :aria-expanded="popup === 'menu'" @click="togglePopup('menu')"><EllipsisVertical /></button>
      <div v-if="finding" class="row finder" role="search">
        <Search /><input ref="finder" v-model="query" placeholder="在网页中查找" aria-label="在网页中查找"
          @input="find()" @keydown.enter="find(true, $event.shiftKey)" @keydown.esc="closeFind">
        <small>{{ matches.index }} / {{ matches.count }}</small>
        <button class="ico" title="上一个" @click="find(true, true)"><ChevronUp /></button>
        <button class="ico" title="下一个" @click="find(true)"><ChevronDown /></button>
        <button class="ico" title="关闭" @click="closeFind"><X /></button>
      </div>
      <div v-if="active?.loading" class="progress" />
    </nav>
    <nav v-if="showBookmarkBar" class="row bookmark-bar" aria-label="书签栏"
      @contextmenu.prevent="showBookmarkMenu($event)">
      <div class="row pinned">
        <button v-for="site in pinned" :key="site.url" class="row" :title="site.url"
          @click="navigate(site.url, $event.metaKey || $event.ctrlKey, false)" @click.middle="navigate(site.url, true, false)"
          @contextmenu.prevent.stop="showBookmarkMenu($event, site)">
          <Globe2 /><span class="clip">{{ site.title }}</span>
        </button>
        <small v-if="!pinned.length">点击地址栏中的星标，将常用网站添加到这里</small>
      </div>
      <button class="row" @click="manage('bookmarks')"><BookMarked />所有书签</button>
    </nav>
    <div class="workspace">
      <section ref="viewport" class="viewport">
        <LockedTab v-if="active?.locked" :key="active.id" :tab="active" @chat="assistant?.launch()" />
        <div v-show="!active?.locked" class="pages" :inert="!!active?.locked">
        <!-- Cache drafts and search only for tabs still open. -->
        <KeepAlive v-for="tab in managementTabs" :key="tab.id">
          <Manager v-if="active?.id === tab.id && tab.page" ref="managers" :page="tab.page" @plugin="assistant?.composePlugin($event)" />
        </KeepAlive>
        <Home v-if="active && !active.url && !active.page" :key="active.id" @ask="assistant?.launch($event)" @resume="assistant?.resume($event)" />
        <img v-else-if="backdrop" class="backdrop" :src="backdrop" alt="">
        <div v-else-if="active?.error" class="error-page">
          <TriangleAlert /><h2>{{ active.error }}</h2>
          <p class="clip muted">{{ active.url }}</p>
          <button class="primary" @click="act({ type: 'reload' })">重新加载</button>
        </div>
        </div>
      </section>
      <Teleport :to="panelHost || 'body'" :disabled="!panelHost">
        <div ref="panelFrame" v-show="!!panel && !picking" :inert="!panel || picking" class="assistant-popup" :class="{ dragging: drag, resizing, native: panelHost }"
          :style="inlineStyle" @pointermove="movePanel" @lostpointercapture.self="drag = undefined">
          <ChatPanel ref="assistant" :ready="panelReady" :picking="picking" @drag-start="startDrag" @find="showFind" @add-region="togglePicker" />
          <div class="handle" title="拖动调整宽度，双击恢复默认宽度"
            @pointerdown="startResize" @lostpointercapture="resizing = false" @pointermove="resize" @dblclick="preferred = defaultWidth" />
        </div>
      </Teleport>
    </div>
    <ToolbarPopup v-if="popup" :key="popup" :kind="popup" @create="create" @find="showFind()" />
    <TabMenu v-if="tabMenu && menuTab" :key="`${tabMenu.id}:${tabMenu.x}:${tabMenu.y}`"
      :tab="menuTab" :index="menuIndex" :x="tabMenu.x" :y="tabMenu.y"
      @close="tabMenu = null" @assist="assistant?.targetPage($event)" />
    <BookmarkMenu v-if="bookmarkMenu" :key="`${bookmarkMenu.target.kind}:${bookmarkMenu.x}:${bookmarkMenu.y}`"
      :target="bookmarkMenu.target" :x="bookmarkMenu.x" :y="bookmarkMenu.y" @close="bookmarkMenu = null" />
    <BookmarkDialogs />
    <HttpAuthDialog v-if="state.httpAuth" :key="state.httpAuth.requestId" :prompt="state.httpAuth" />
    <Library v-if="dialog" />
    <div v-else-if="notice" class="toast" role="status">{{ notice }}</div>
    <FeedbackHost />
    <TooltipLayer v-if="!dialog && !popup" />
  </main>
</template>

<style scoped>
.pages { height:100% }
.lock { width:14px; height:14px; margin-inline:4px; color:var(--accent) }
.locked .tabLabel { min-width:0 }
.tab.working::after { content:''; position:absolute; bottom:0; left:6px; right:6px; height:2px; border-radius:2px;
  background:linear-gradient(100deg,#6884ff,#43d5d3,#9471ff,#6884ff) 0 0 / 200% 100%; pointer-events:none }
@media (prefers-reduced-motion:no-preference) {
  .tab.working::after { animation:task-flow 2.4s linear infinite }
}
@keyframes task-flow { to { background-position:200% 0 } }
.omni { position:relative; flex:1; min-width:0; display:flex; margin:0 7px }
.omni .omnibox { flex:1; min-width:0; margin:0 }
.omnibox .site-controls { width:26px; height:26px; margin-left:-9px; margin-right:-3px; background:var(--paper); color:var(--ink) }
.site-controls svg { width:15px; height:15px }
.omnibox .site-controls.insecure { color:var(--danger) }
.element-picker { flex:none; padding:5px; color:var(--solid); border-radius:50% }
.element-picker svg { width:15px; height:15px }
.element-picker:hover { background:var(--tint) }
.element-picker[aria-pressed=true] { color:var(--ec-on-accent); background:var(--solid) }
.suggestions { position:absolute; z-index:5; top:calc(100% + 6px); left:0; right:0; max-height:min(360px,60vh); overflow:auto;
  padding:6px; border:1px solid var(--line); border-radius:14px; background:var(--paper);
  box-shadow:0 2px 6px #0002,0 12px 32px #0002; font-size:13px }
.suggestions .option { width:100%; height:38px; padding:0 10px; gap:10px; border-radius:9px; text-align:left }
.suggestions .option.active,.suggestions .option:hover { background:var(--hover) }
.suggestions .option svg,.suggestions .option img { width:16px; height:16px; flex:none; color:var(--secondary); border-radius:3px }
.suggestions .option span { flex:1; min-width:0 }
.suggestions .option small { max-width:52%; flex:none; color:var(--muted) }
.backdrop { position:absolute; inset:0; width:100%; height:100%; pointer-events:none }
.toolbar .ico { border-radius:50% }
.toolbar .ico[aria-expanded=true] { background:var(--tint); color:var(--accent) }
.bookmark-bar { flex:none; padding:2px 12px 4px; background:var(--paper); border-bottom:1px solid var(--line) }
.bookmark-bar button { flex:none; max-width:175px; font-size:12px; padding:6px 10px; border-radius:20px }
.bookmark-bar button:hover { background:var(--hover) }
.bookmark-bar svg { width:15px; height:15px; color:var(--secondary) }
.pinned { flex:1; overflow:auto; scrollbar-width:none; gap:1px; padding-left:4px }
.extension-buttons { gap:1px; max-width:15vw; overflow-x:auto; scrollbar-width:none }
.extension-buttons button { position:relative }
.downloads { position:relative }
.downloads small { position:absolute; right:0; top:0; font-size:10px; line-height:14px; min-width:14px; border-radius:9px; background:var(--solid); color:white }
.silent { width:13px; height:13px; flex:none; color:var(--secondary); margin-left:2px }
.toast { max-width:60vw; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
</style>
