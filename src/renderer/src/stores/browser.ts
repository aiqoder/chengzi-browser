import { computed, ref, watch } from 'vue'
import { internalPages, isPrivate, type ManagementPage, type SettingsSection } from '../../../shared/browser-extra'
import type { BrowserAction, BrowserState, ModelConfig, Site } from '../../../shared/types'

export const api = window.chengzi
export const mac = api.platform === 'darwin'
export const mod = mac ? '⌘' : 'Ctrl+'
export const state = ref<BrowserState>({ tabs: [], profiles: [], active: '', autoCloseAI: true })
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
export { internalPages, type SettingsSection } from '../../../shared/browser-extra'
export const settingsSection = ref<SettingsSection>('appearance')
export function manage(page: ManagementPage, section: SettingsSection = 'appearance') {
  dialog.value = ''
  popup.value = ''
  panel.value = ''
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
// 固定页签独立于网页列表，保留上次选中的网页作为提问上下文。
export const panel = ref<'' | 'chat' | 'tasks'>('')
const unseen = { chat: ref(new Set<string>()), tasks: ref(new Set<string>()) }
export const chatBadge = computed(() => !!profile.value && unseen.chat.value.has(profile.value))
export const taskBadge = computed(() => !!profile.value && unseen.tasks.value.has(profile.value))
export function markCompleted(kind: 'chat' | 'tasks', space: string) {
  if (space !== profile.value || panel.value !== kind) unseen[kind].value.add(space)
}
watch([panel, profile], ([kind, space]) => {
  if (kind && space) unseen[kind].value.delete(space)
})
watch(state, ({ profiles }) => {
  for (const set of Object.values(unseen)) {
    for (const id of set.value) if (!profiles.some(p => p.id === id)) set.value.delete(id)
  }
})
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
export const bookmarkFolders = profileData<{ name: string; profile: string }>('bookmark-folders')
export const notes = profileData<{ text: string; time: number; profile: string }>('notes')
export const myBookmarks = computed(() => bookmarks.value.filter(s => s.profile === profile.value))
export const myHistory = computed(() => history.value.filter(s => s.profile === profile.value))
export const barFolder = '书签栏'
export const otherFolder = '其他书签'
export const folderOf = (site: Site) => site.folder || barFolder
export const folders = computed(() => [...new Set([
  barFolder, otherFolder,
  ...bookmarkFolders.value.filter(f => f.profile === profile.value).map(f => f.name),
  ...myBookmarks.value.map(folderOf)
])])
export const fixedFolders = new Set([barFolder, otherFolder])
export const marked = computed(() => myBookmarks.value.find(s => s.url === active.value?.url))
export const justAdded = ref(false)

export interface BookmarkClip {
  cut: boolean
  rows: Site[]
  /** 剪切/复制文件夹时记录来源文件夹。 */
  folder?: string
}
export const bookmarkClip = ref<BookmarkClip | null>(null)

export type BookmarkDialog =
  | { kind: 'edit'; site?: Site; folder: string }
  | { kind: 'new-folder' }
  | { kind: 'rename-folder'; folder: string }
  | { kind: 'remove-sites'; sites: Site[] }
  | { kind: 'remove-folder'; folder: string }
export const bookmarkDialog = ref<BookmarkDialog | null>(null)

export function clipBookmarks(rows: Site[], cut = false, folder?: string) {
  bookmarkClip.value = { cut, rows: [...rows], folder }
  toast(cut ? '已剪切' : '已复制')
}

function snapshotSite(site: Site) {
  return {
    title: site.title, url: site.url, time: site.time, profile: site.profile,
    ...(site.favicon ? { favicon: site.favicon } : {})
  }
}

function dropFolderEntry(name: string) {
  if (fixedFolders.has(name)) return
  bookmarkFolders.value = bookmarkFolders.value.filter(f => !(f.profile === profile.value && f.name === name))
}

function uniqueFolderName(base: string) {
  const taken = new Set(folders.value)
  if (!taken.has(base)) return base
  for (let i = 2; i < 1000; i++) {
    const name = `${base} ${i}`
    if (!taken.has(name)) return name
  }
  return `${base} 副本`
}

export function pasteBookmarks(target: string) {
  const clip = bookmarkClip.value
  const owner = profile.value
  if (!clip || !owner) return false
  const folder = target || barFolder
  if (clip.folder) {
    if (clip.cut) {
      const source = clip.folder
      if (source !== folder) {
        for (const row of clip.rows) row.folder = folder
        dropFolderEntry(source)
      }
      bookmarkClip.value = null
      toast(source === folder ? '已移动到当前文件夹' : `已移动到「${folder}」`)
      return true
    }
    const name = uniqueFolderName(clip.folder)
    const rows = clip.rows.map(row => ({ ...snapshotSite(row), profile: owner, time: Date.now(), folder: name }))
    if (!fixedFolders.has(name)) bookmarkFolders.value.push({ name, profile: owner })
    bookmarks.value = [...rows, ...bookmarks.value]
    toast(`已粘贴到「${name}」`)
    return true
  }
  if (clip.cut) {
    const removing = new Set(clip.rows)
    bookmarks.value = bookmarks.value.filter(row => !removing.has(row))
  }
  const rows = clip.rows.map(row => ({ ...snapshotSite(row), profile: owner, time: Date.now(), folder }))
  bookmarks.value = [...rows, ...bookmarks.value]
  if (clip.cut) bookmarkClip.value = null
  toast(clip.cut ? '已移动书签' : '已粘贴书签')
  return true
}

export function removeBookmarks(rows: Site[]) {
  const removing = new Set(rows)
  bookmarks.value = bookmarks.value.filter(row => !removing.has(row))
}

export function createFolder(name: string): string | undefined {
  const clean = name.trim()
  if (!profile.value) return '请先打开一个标签页'
  if (!clean) return '请输入文件夹名称'
  if (clean.length > 64) return '文件夹名称不能超过 64 个字符'
  if (folders.value.includes(clean)) return '同名文件夹已存在'
  bookmarkFolders.value.push({ name: clean, profile: profile.value })
  return undefined
}

export function renameFolder(from: string, to: string): string | undefined {
  const clean = to.trim()
  if (!profile.value) return '请先打开一个标签页'
  if (fixedFolders.has(from)) return '内置文件夹不能重命名'
  if (!clean) return '请输入文件夹名称'
  if (clean === from) return undefined
  if (clean.length > 64) return '文件夹名称不能超过 64 个字符'
  if (folders.value.includes(clean)) return '同名文件夹已存在'
  for (const row of myBookmarks.value) if (folderOf(row) === from) row.folder = clean
  const entry = bookmarkFolders.value.find(f => f.profile === profile.value && f.name === from)
  if (entry) entry.name = clean
  return undefined
}

export function deleteFolder(name: string) {
  if (!profile.value || fixedFolders.has(name)) return
  removeBookmarks(myBookmarks.value.filter(row => folderOf(row) === name))
  dropFolderEntry(name)
}

export async function act(action: BrowserAction) {
  try {
    await api.act(action)
    if (['switch', 'open', 'restore', 'restore-tab', 'duplicate', 'copy-to-profile', 'switch-profile', 'create-profile'].includes(action.type)) panel.value = ''
    return true
  } catch (error) { toast(cleanError(error)); return false }
}

export function cleanError(error: unknown) {
  return String(error).split('Error: ').at(-1) || '操作失败，请重试'
}

export function searchURL(query: string) {
  return engines[engine.value] + encodeURIComponent(query)
}

export function address(input: string, allowSearch = true): string | undefined {
  const raw = input.trim()
  if (!raw) return
  // 右键「查看网页源代码」打开的标签，地址栏里带 view-source: 前缀，回车可按原样重新加载。
  if (/^view-source:/i.test(raw)) {
    const inner = address(raw.slice('view-source:'.length), false)
    return inner && `view-source:${inner}`
  }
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
  void act({ type: fresh || panel.value || active.value?.locked ? 'open' : 'navigate', url })
}

export function bookmark() {
  const tab = active.value
  if (!tab?.url) return manage('bookmarks')
  justAdded.value = !marked.value
  if (!marked.value) {
    bookmarks.value.unshift({ title: tab.title, url: tab.url, profile: tab.profile, time: Date.now(), folder: barFolder,
      ...(tab.favicon ? { favicon: tab.favicon } : {}) })
  }
  togglePopup('star')
}

export function faviconOf(site: Pick<Site, 'url' | 'favicon'>) {
  if (site.favicon) return site.favicon
  const parsed = URL.parse(site.url)
  return parsed && /^https?:$/.test(parsed.protocol) ? `${parsed.origin}/favicon.ico` : undefined
}

export function record(site: Site) {
  const { title, url, profile, time, favicon } = site
  if (isPrivate(profile)) return
  const today = new Date(time).setHours(0, 0, 0, 0)
  const previous = history.value.find(s => s.url === url && s.profile === profile)
  const icon = favicon || previous?.favicon
  history.value = [{ title, url, profile, time, ...(icon ? { favicon: icon } : {}) }, ...history.value.filter(s =>
    s.url !== url || profile !== s.profile || s.time < today)].slice(0, 500)
}

export async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); toast('已复制') }
  catch { toast('无法访问剪贴板，请手动复制') }
}
