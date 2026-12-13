import { computed, ref, watch } from 'vue'
import { isPrivate, type ManagementPage } from '../../../shared/browser-extra'
import type { BrowserAction, BrowserState, ModelConfig, SearchMode, Site } from '../../../shared/types'

export const api = window.chengzi
export const mac = api.platform === 'darwin'
export const mod = mac ? '⌘' : 'Ctrl+'
export const state = ref<BrowserState>({ tabs: [], profiles: [], active: '' })
export const active = computed(() => state.value.tabs.find(tab => tab.id === state.value.active))
export const profile = computed(() => active.value?.profile)
export const currentProfile = computed(() => state.value.profiles.find(p => p.id === profile.value))
export const profileName = computed(() => currentProfile.value?.name || '默认')
export const downloads = computed(() => state.value.downloads?.filter(d => d.profile === profile.value) ?? [])
export const model = ref<ModelConfig | null>(null)
export type Dialog = 'profiles' | 'notes' | 'links' | ''
export const dialog = ref<Dialog>('')
export type Popup = 'menu' | 'star' | 'history' | 'bookmarks' | 'downloads'
export const popup = ref<Popup | ''>('')
export const keys = {
  bookmarks: mac ? '⌥⌘B' : 'Ctrl+Shift+O', history: mac ? '⌘Y' : 'Ctrl+H',
  downloads: mac ? '⇧⌘J' : 'Ctrl+J', chat: mac ? '⌘J' : 'Ctrl+Shift+J',
  bookmarkBar: mac ? '⇧⌘B' : 'Ctrl+Shift+B'
}
export function togglePopup(id: Popup) {
  popup.value = popup.value === id ? '' : id
}
watch(dialog, value => { if (value) popup.value = '' })
watch(() => [active.value?.id, active.value?.url] as const, ([id, url], [old, previous]) => {
  if (id !== old || url !== previous) popup.value = ''
})

// Internal tabs have an empty web URL; only the omnibox interprets these addresses.
export const internalPages = {
  bookmarks: 'chengzi://bookmarks', history: 'chengzi://history', downloads: 'chengzi://downloads',
  settings: 'chengzi://settings', appearance: 'chengzi://settings/appearance', search: 'chengzi://settings/search',
  profiles: 'chengzi://settings/profiles', model: 'chengzi://settings/model',
  design: 'chengzi://design', about: 'chengzi://about', newtab: 'chengzi://newtab'
} as const
export type SettingsSection = Exclude<keyof typeof internalPages, ManagementPage | 'newtab'>
export const settingsSection = ref<SettingsSection>('appearance')
export function manage(page: ManagementPage, section: SettingsSection = 'appearance') {
  dialog.value = ''
  popup.value = ''
  if (page === 'settings') settingsSection.value = section
  void act({ type: 'manage', page })
}
export const internalAddress = computed(() => {
  const page = active.value?.page
  if (page) return internalPages[page === 'settings' ? settingsSection.value : page]
  return active.value && !active.value.url ? internalPages.newtab : ''
})
export const copyTab = ref('')
export function showProfiles(tab = '') {
  copyTab.value = tab
  dialog.value = 'profiles'
}
watch(dialog, value => { if (value !== 'profiles') copyTab.value = '' })
export const panel = ref(false)
export const notice = ref('')
let timer: number
export function toast(text: string) {
  notice.value = text
  clearTimeout(timer)
  timer = window.setTimeout(() => { notice.value = '' }, 2800)
}

export function saved<T>(name: string, initial: T, batchMs = 0, persist?: (value: T) => T) {
  let value: T = initial
  try { value = JSON.parse(localStorage.getItem(name) || 'null') ?? initial } catch { /* 使用初始值 */ }
  let last = persist ? JSON.stringify(value) : undefined
  const data = ref(value) as import('vue').Ref<T>
  let queued: number | undefined
  function flush() {
    clearTimeout(queued)
    queued = undefined
    try {
      const json = JSON.stringify(persist ? persist(data.value) : data.value)
      if (json === last) return
      localStorage.setItem(name, json)
      if (persist) last = json
    }
    catch { toast('本机存储空间不足，请清理历史记录或会话') }
  }
  watch(data, () => {
    if (!batchMs) flush()
    else queued ??= window.setTimeout(flush, batchMs)
  }, { deep: true })
  if (batchMs) window.addEventListener('pagehide', () => { if (queued) flush() })
  return data
}

export const engines = {
  Bing: 'https://www.bing.com/search?q=',
  Google: 'https://www.google.com/search?q=',
  百度: 'https://www.baidu.com/s?wd=',
  DuckDuckGo: 'https://duckduckgo.com/?q='
}
export const engine = saved<keyof typeof engines>('engine', 'Bing')
export const showBookmarkBar = saved('showBookmarkBar', false)
export const showHome = saved('showHome', true)
export const searchMode = saved<SearchMode>('assistant-search', 'auto')
// Filter at serialization time, not just on insert: private notes may be edited
// in memory, and the next normal bookmark must never flush those private rows.
function profileData<T extends { profile: string }>(key: string) {
  const rows = saved<T[]>(key, [], 0, all => all.filter(row => typeof row?.profile === 'string' && !isPrivate(row.profile)))
  if (!Array.isArray(rows.value)) rows.value = []
  watch(() => state.value.profiles.map(p => p.id).join(','), ids => {
    if (!ids) return
    const live = new Set(ids.split(','))
    const kept = rows.value.filter(row => live.has(row?.profile))
    if (kept.length !== rows.value.length) rows.value = kept
  }, { immediate: true })
  return rows
}
export const history = profileData<Site>('visits')
export const bookmarks = profileData<Site>('bookmarks')
export const notes = profileData<{ text: string; time: number; profile: string }>('notes')
export const myBookmarks = computed(() => bookmarks.value.filter(s => s.profile === profile.value))
export const myHistory = computed(() => history.value.filter(s => s.profile === profile.value))
export const barFolder = '书签栏'
export const folderOf = (site: Site) => site.folder || barFolder
export const folders = computed(() => [...new Set([barFolder, '其他书签', ...myBookmarks.value.map(folderOf)])])
export const marked = computed(() => myBookmarks.value.find(s => s.url === active.value?.url))
export const justAdded = ref(false)

export async function act(action: BrowserAction) {
  try { await api.act(action); return true }
  catch (error) { toast(cleanError(error)); return false }
}

export function cleanError(error: unknown) {
  return String(error).split('Error: ').at(-1) || '操作失败，请重试'
}

export function searchURL(query: string) {
  return engines[engine.value] + encodeURIComponent(query)
}

export function address(input: string, allowSearch = true) {
  const raw = input.trim()
  if (!raw) return
  const host = /^(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|\[[\da-f:]+\])(?::\d+)?(?:[/?#]|$)/i.test(raw)
  const domain = /^[^\s/:?#@]+\.[\p{L}\d-]+(?::\d+)?(?:[/?#]|$)/u.test(raw)
  let value = raw
  if (!/^https?:\/\//i.test(raw)) {
    if (host || domain) value = (host ? 'http://' : 'https://') + raw
    else if (allowSearch && !/^[a-z][\w+.-]*:/i.test(raw)) return searchURL(raw)
    else return
  }
  const parsed = URL.parse(value)
  if (parsed && !parsed.username && !parsed.password && /^https?:$/.test(parsed.protocol)) return parsed.href
}

export function navigate(value: string, fresh = false, allowSearch = true) {
  const url = address(value, allowSearch)
  if (!url) { toast('不支持的地址，请使用 HTTP 或 HTTPS'); return }
  dialog.value = ''
  popup.value = ''
  void act({ type: fresh ? 'open' : 'navigate', url })
}

export function bookmark() {
  const tab = active.value
  if (!tab?.url) return manage('bookmarks')
  justAdded.value = !marked.value
  if (!marked.value) {
    bookmarks.value.unshift({ title: tab.title, url: tab.url, profile: tab.profile, time: Date.now(), folder: barFolder })
  }
  togglePopup('star')
}

export function record(site: Site) {
  const { title, url, profile, time } = site
  if (isPrivate(profile)) return
  const today = new Date(time).setHours(0, 0, 0, 0)
  history.value = [{ title, url, profile, time }, ...history.value.filter(s =>
    s.url !== url || profile !== s.profile || s.time < today)].slice(0, 500)
}

export async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); toast('已复制') }
  catch { toast('无法访问剪贴板，请手动复制') }
}
