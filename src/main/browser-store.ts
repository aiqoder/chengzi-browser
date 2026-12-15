import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { BrowserState, Tab } from '../shared/types'
import { pageTitles, type ManagementPage } from '../shared/browser-extra'
import { atomicWrite, persistentId, restoreProfiles } from './browser-profiles'

export { defaultProfile } from '../shared/browser-extra'

export function httpUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 32_768) return
  const url = URL.parse(value)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return
  if (url.href.length <= 32_768) return url.href
}

/**
 * 标签页可以加载的目标地址：普通 http(s)，或「查看源代码」页
 * （Chromium 的 view-source: 前缀，内层仍只允许不含账号密码的 http(s)）。
 *
 * 网页自身发起的导航仍会被 will-navigate 过滤器挡回 http(s)，
 * view-source 只能由右键菜单、地址栏或恢复标签发起。
 */
export function pageUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 32_768) return
  if (!value.startsWith('view-source:')) return httpUrl(value)
  const inner = httpUrl(value.slice('view-source:'.length))
  return inner && `view-source:${inner}`
}

export const isSource = (url: string) => url.startsWith('view-source:')

/** 源代码页的标题用内层域名，不必等页面自己回报（它回报的是完整 view-source 地址）。 */
export function urlTitle(url: string) {
  if (!isSource(url)) return new URL(url).hostname
  try { return `源代码：${new URL(url.slice('view-source:'.length)).hostname}` } catch { return '源代码' }
}

export function newTab(profile: string, url = ''): Tab {
  return {
    id: randomUUID(), profile, url, title: url ? urlTitle(url) : '新标签页',
    loading: false, back: false, forward: false
  }
}

export function restoreTabs(file: string) {
  let saved: BrowserState | undefined
  try {
    saved = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('无法恢复上次的标签')
  }
  const registry = restoreProfiles(file, saved?.profiles)
  const tabs: Tab[] = []
  if (Array.isArray(saved?.tabs)) {
    for (const t of saved.tabs) {
      if (!t || !registry.profiles.some(p => p.id === t.profile)) continue
      const url = t.url === '' ? '' : pageUrl(t.url)
      if (url === undefined) continue
      const tab = newTab(t.profile, url)
      if (typeof t.id === 'string' && /^[\w-]{1,64}$/.test(t.id) && !tabs.some(x => x.id === t.id)) {
        tab.id = t.id
      }
      if (url && typeof t.title === 'string' && t.title.trim()) tab.title = t.title.slice(0, 512)
      if (t.selected === true) tab.selected = true
      if (t.muted === true) tab.muted = true
      if (url && !isSource(url)) tab.favicon = httpUrl(t.favicon)
      if (!url && typeof t.page === 'string' && Object.hasOwn(pageTitles, t.page)) {
        tab.page = t.page
        tab.title = pageTitles[t.page]
      }
      tabs.push(tab)
    }
  }
  if (!tabs.length) tabs.push(newTab(registry.last))
  const active = tabs.find(t => t.id === saved?.active) ?? tabs.find(t => t.profile === registry.last && t.selected)
    ?? tabs.find(t => t.profile === registry.last) ?? tabs[0]
  return { ...registry, tabs, active: active.id, autoCloseAI: saved?.autoCloseAI !== false }
}

export function saveTabs(file: string, state: BrowserState): void {
  const profiles = state.profiles.filter(p => !p.private && persistentId.test(p.id))
  const tabs = state.tabs.filter(t => !t.scheduled && profiles.some(p => p.id === t.profile))
    .map(({ id, profile, url, title, favicon, page, muted, selected }) => ({ id, profile, url, title, favicon, page, muted, selected }))
  const active = tabs.find(t => t.id === state.active)?.id
  try {
    // Whitelist fields: never serialize downloads, private tabs or their active ID.
    atomicWrite(file, { profiles, tabs, active, autoCloseAI: state.autoCloseAI })
  } catch {
    console.warn('无法保存浏览器标签')
  }
}
