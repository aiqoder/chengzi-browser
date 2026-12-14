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

export function newTab(profile: string, url = ''): Tab {
  return {
    id: randomUUID(), profile, url, title: url ? new URL(url).hostname : '新标签页',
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
      const url = t.url === '' ? '' : httpUrl(t.url)
      if (url === undefined) continue
      const tab = newTab(t.profile, url)
      if (typeof t.id === 'string' && /^[\w-]{1,64}$/.test(t.id) && !tabs.some(x => x.id === t.id)) {
        tab.id = t.id
      }
      if (url && typeof t.title === 'string' && t.title.trim()) tab.title = t.title.slice(0, 512)
      if (url) tab.favicon = httpUrl(t.favicon)
      if (!url && typeof t.page === 'string' && Object.hasOwn(pageTitles, t.page)) {
        tab.page = t.page
        tab.title = pageTitles[t.page]
      }
      tabs.push(tab)
    }
  }
  if (!tabs.length) tabs.push(newTab(registry.last))
  const active = tabs.find(t => t.id === saved?.active) ?? tabs.find(t => t.profile === registry.last) ?? tabs[0]
  return { ...registry, tabs, active: active.id }
}

export function saveTabs(file: string, state: BrowserState): void {
  const profiles = state.profiles.filter(p => !p.private && persistentId.test(p.id))
  const tabs = state.tabs.filter(t => profiles.some(p => p.id === t.profile))
    .map(({ id, profile, url, title, favicon, page }) => ({ id, profile, url, title, favicon, page }))
  const active = tabs.find(t => t.id === state.active)?.id
  try {
    // Whitelist fields: never serialize downloads, private tabs or their active ID.
    atomicWrite(file, { profiles, tabs, active })
  } catch {
    console.warn('无法保存浏览器标签')
  }
}
