import { isTemporaryPage, localFile, mediaFile, parsePlayer, playerAddress } from '../../../shared/addresses'
import { computed, ref, watch } from 'vue'
import { internalPage, internalPageAddress, internalPages, type ManagementPage, type SettingsSection } from '../../../shared/browser-extra'
import type { BrowserAction, BrowserState, ActiveModel, Site } from '../../../shared/types'

export const api = window.chengzi
export const mac = api.platform === 'darwin'
export const mod = mac ? '⌘' : 'Ctrl+'
export const state = ref<BrowserState>({ tabs: [], groups: [], active: '' })
export const active = computed(() => state.value.tabs.find(tab => tab.id === state.value.active))
export const downloads = computed(() => state.value.downloads ?? [])
export const model = ref<ActiveModel | null>(null)
export type Dialog = 'links' | ''
export const dialog = ref<Dialog>('')
export type Popup = `plugin-${string}` | 'site' | 'translation' | 'menu' | 'star' | 'history' | 'bookmarks' | 'downloads' | 'extensions'
export const popup = ref<Popup | ''>('')
export const keys = {
  bookmarks: mac ? '⌥⌘B' : 'Ctrl+Shift+O', history: mac ? '⌘Y' : 'Ctrl+H',
  downloads: mac ? '⇧⌘J' : 'Ctrl+J', chat: mac ? '⌘J' : 'Ctrl+Shift+J',
  bookmarkBar: mac ? '⇧⌘B' : 'Ctrl+Shift+B'
}
export function togglePopup(id: Popup) {
  popup.value = popup.value === id ? '' : id
}
watch([() => state.value.siteOrigin, () => active.value?.documentId], () => {
  if (popup.value === 'site') popup.value = ''
})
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
  if (page === 'settings') settingsSection.value = section
  void act({ type: 'manage', page })
}
export const internalAddress = computed(() => {
  const page = active.value?.page
  if (page) return internalPages[page === 'settings' ? settingsSection.value : page]
  return active.value && !active.value.url ? internalPages.newtab : ''
})
export const panel = ref<'' | 'chat' | 'tasks'>('')
export const chatBadge = ref(false)
export const taskBadge = ref(false)
const unseen = { chat: chatBadge, tasks: taskBadge }
export function markCompleted(kind: 'chat' | 'tasks') {
  if (panel.value !== kind) unseen[kind].value = true
}
watch(panel, kind => { if (kind) unseen[kind].value = false })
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
// 兼容旧版持久记录，不导入临时浏览数据。
export function records<T extends object>(key: string, batchMs = 0) {
  const rows = saved<T[]>(key, [], batchMs)
  if (!Array.isArray(rows.value)) rows.value = []
  else if (rows.value.some(row => !row || typeof row !== 'object' || 'profile' in row)) {
    rows.value = rows.value.filter(row => row && typeof row === 'object' &&
      (!('profile' in row) || /^p_[a-z0-9_]+$/.test(String(row.profile))))
    for (const row of rows.value) if ('profile' in row) delete row.profile
  }
  return rows
}
export const history = records<Site>('visits')
export const bookmarks = records<Site>('bookmarks')
export const bookmarkFolders = records<{ name: string }>('bookmark-folders')
export const myBookmarks = bookmarks
export const myHistory = history
export const barFolder = '书签栏'
export const otherFolder = '其他书签'
export const folderOf = (site: Site) => site.folder || barFolder
export const folders = computed(() => [...new Set([
  barFolder, otherFolder,
  ...bookmarkFolders.value.map(f => f.name),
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
    title: site.title, url: site.url, time: site.time,
    ...(site.favicon ? { favicon: site.favicon } : {})
  }
}

function dropFolderEntry(name: string) {
  if (fixedFolders.has(name)) return
  bookmarkFolders.value = bookmarkFolders.value.filter(f => f.name !== name)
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
  if (!clip) return false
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
    const rows = clip.rows.map(row => ({ ...snapshotSite(row), time: Date.now(), folder: name }))
    if (!fixedFolders.has(name)) bookmarkFolders.value.push({ name })
    bookmarks.value = [...rows, ...bookmarks.value]
    toast(`已粘贴到「${name}」`)
    return true
  }
  if (clip.cut) {
    const removing = new Set(clip.rows)
    bookmarks.value = bookmarks.value.filter(row => !removing.has(row))
  }
  const rows = clip.rows.map(row => ({ ...snapshotSite(row), time: Date.now(), folder }))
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
  if (!clean) return '请输入文件夹名称'
  if (clean.length > 64) return '文件夹名称不能超过 64 个字符'
  if (folders.value.includes(clean)) return '同名文件夹已存在'
  bookmarkFolders.value.push({ name: clean })
  return undefined
}

export function renameFolder(from: string, to: string): string | undefined {
  const clean = to.trim()
  if (fixedFolders.has(from)) return '内置文件夹不能重命名'
  if (!clean) return '请输入文件夹名称'
  if (clean === from) return undefined
  if (clean.length > 64) return '文件夹名称不能超过 64 个字符'
  if (folders.value.includes(clean)) return '同名文件夹已存在'
  for (const row of myBookmarks.value) if (folderOf(row) === from) row.folder = clean
  const entry = bookmarkFolders.value.find(f => f.name === from)
  if (entry) entry.name = clean
  return undefined
}

export function deleteFolder(name: string) {
  if (fixedFolders.has(name)) return
  removeBookmarks(myBookmarks.value.filter(row => folderOf(row) === name))
  dropFolderEntry(name)
}

export function translatePage(mode: import('../../../shared/translation').PageTranslation['mode']) {
  popup.value = ''
  const documentId = active.value?.documentId
  if (documentId) void act({ type: 'translate', documentId, mode })
}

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

export function address(input: string, allowSearch = true): string | undefined {
  const raw = input.trim()
  if (!raw) return
  if (/^chengzi:/i.test(raw)) return internalPageAddress(raw) ?? parsePlayer(raw)
  const file = localFile(raw)
  if (file) return mediaFile.test(new URL(file).pathname) ? playerAddress(file) : file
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
  if (!url) { toast('地址无效，请使用 HTTP、HTTPS、本地文件或橙子内部地址'); return }
  const target = internalPage(url)
  if (target) return manage(target.page, target.section)
  dialog.value = ''
  popup.value = ''
  void act({ type: fresh || active.value?.locked ? 'open' : 'navigate', url })
}

export function bookmark() {
  const tab = active.value
  if (!tab?.url) return manage('bookmarks')
  if (isTemporaryPage(tab.url)) return toast('临时页面无法添加到书签')
  justAdded.value = !marked.value
  if (!marked.value) {
    bookmarks.value.unshift({ title: tab.title, url: tab.url, time: Date.now(), folder: barFolder,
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
  const { title, url, time, favicon } = site
  const today = new Date(time).setHours(0, 0, 0, 0)
  const previous = history.value.find(s => s.url === url)
  const icon = favicon || previous?.favicon
  history.value = [{ title, url, time, ...(icon ? { favicon: icon } : {}) }, ...history.value.filter(s =>
    s.url !== url || s.time < today)].slice(0, 500)
}

export async function revealFile(path: string, workspace?: string) {
  const shown = await api.revealFile(path, workspace).catch(() => false)
  if (!shown) toast('无法定位文件，文件可能已移动、删除或受访问策略限制')
}

export async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); toast('已复制') }
  catch { toast('无法访问剪贴板，请手动复制') }
}
