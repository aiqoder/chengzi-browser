import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { BrowserState, Tab, TabGroup } from '../shared/types'
import { localFile, parsePlayer } from '../shared/addresses'
import { pageTitles } from '../shared/browser-extra'

// 沿用原默认分区，升级时保留已有登录。仅定时任务使用独立内存会话。
export const webPartition = 'persist:czprofile-p_default'

export function atomicWrite(file: string, data: unknown): void {
  const temporary = file + '.tmp'
  writeFileSync(temporary, JSON.stringify(data), { mode: 0o600 })
  renameSync(temporary, file)
}

export function httpUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 32_768) return
  const url = URL.parse(value)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return
  if (url.href.length <= 32_768) return url.href
}

/** Chromium 自行加载，返回值仅用于标签展示，尤其不要把 data: 正文送往应用界面。 */
export function webPageUrl(raw: string): string | undefined {
  if (/^data:/i.test(raw)) return 'data:'
  if (raw.length > 32768) return
  if (/^about:blank(?:[?#]|$)/i.test(raw)) return raw
  if (/^blob:/i.test(raw)) {
    const inner = raw.slice(5)
    if (httpUrl(inner) || /^null\/[\da-f-]+(?:[?#]|$)/i.test(inner)) return raw
    return
  }
  return httpUrl(raw)
}

/** 仅用于可信的地址栏、文件拖放和恢复标签。网页导航使用更窄的过滤器。 */
export function pageUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 32_768) return
  if (!value.startsWith('view-source:')) return httpUrl(value) ?? localFile(value) ?? parsePlayer(value)
  const raw = value.slice('view-source:'.length)
  const inner = httpUrl(raw) ?? localFile(raw)
  return inner && `view-source:${inner}`
}

export const isSource = (url: string) => url.startsWith('view-source:')

/** 源代码页的标题用内层域名，不必等页面自己回报（它回报的是完整 view-source 地址）。 */
export function urlTitle(url: string) {
  if (url.startsWith('about:blank')) return '空白页'
  if (url.startsWith('blob:') || url === 'data:') return '临时预览'
  if (parsePlayer(url)) return '橙子播放器'
  if (localFile(url)) return decodeURIComponent(new URL(url).pathname.split('/').at(-1) || '本地文件')
  if (!isSource(url)) return new URL(url).hostname
  try { return `源代码：${new URL(url.slice('view-source:'.length)).hostname}` } catch { return '源代码' }
}

export function newTab(url = ''): Tab {
  return {
    id: randomUUID(), url, title: url ? urlTitle(url) : '新标签页',
    loading: false, back: false, forward: false
  }
}

export function restoreTabs(file: string) {
  let saved: (BrowserState & { cleanShutdown?: boolean }) | undefined
  try {
    saved = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('无法恢复上次的标签')
  }
  const groups = new Map<string, TabGroup>()
  if (Array.isArray(saved?.groups)) {
    for (const g of saved.groups) {
      if (!g || typeof g.id !== 'string' || !/^[\w-]{1,64}$/.test(g.id) || typeof g.title !== 'string') continue
      groups.set(g.id, { id: g.id, title: g.title.slice(0, 60), ai: g.ai === true,
        handoffTabId: typeof g.handoffTabId === 'string' ? g.handoffTabId : undefined })
    }
  }
  const tabs: Tab[] = []
  if (Array.isArray(saved?.tabs)) {
    for (const t of saved.tabs) {
      if (!t || typeof t !== 'object' || t.scheduled) continue
      if ('profile' in t && !/^p_[a-z0-9_]+$/.test(String(t.profile))) continue
      const url = t.url === '' ? '' : pageUrl(t.url)
      if (url === undefined) continue
      const tab = newTab(url)
      if (typeof t.id === 'string' && /^[\w-]{1,64}$/.test(t.id) && !tabs.some(x => x.id === t.id)) {
        tab.id = t.id
      }
      if (url && typeof t.title === 'string' && t.title.trim()) tab.title = t.title.slice(0, 512)
      if (t.groupId && groups.has(t.groupId)) tab.groupId = t.groupId
      if (t.muted === true) tab.muted = true
      if (url && !isSource(url)) tab.favicon = httpUrl(t.favicon)
      if (!url && typeof t.page === 'string' && Object.hasOwn(pageTitles, t.page)) {
        tab.page = t.page
        tab.title = pageTitles[t.page]
      }
      tabs.push(tab)
    }
  }
  if (!tabs.length) tabs.push(newTab())
  const active = tabs.find(t => t.id === saved?.active) ?? tabs[0]
  return { groups, tabs, active: active.id, unclean: saved?.cleanShutdown === false }
}

export function saveTabs(file: string, state: BrowserState, cleanShutdown = false): void {
  const tabs = state.tabs.filter(t => !t.scheduled)
    .map(({ id, groupId, url, title, favicon, page, muted }) => ({ id, groupId, url, title, favicon, page, muted }))
  const groups = state.groups.filter(g => tabs.some(t => t.groupId === g.id))
  const active = tabs.find(t => t.id === state.active)?.id
  try {
    atomicWrite(file, { groups, tabs, active, cleanShutdown })
  } catch {
    console.warn('无法保存浏览器标签')
  }
}
