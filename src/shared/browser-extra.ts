export const pageTitles = {
  bookmarks: '书签管理器', history: '历史记录', downloads: '下载记录', extensions: '扩展程序', notes: '阅读笔记', settings: '设置'
}
export type ManagementPage = keyof typeof pageTitles

/**
 * 应用内页面地址。只在地址栏和应用界面里解释，永远不会作为网站加载；
 * 地址形如 chengzi://downloads，是应用内的页面标识，不是网页。
 */
export const internalPages = {
  bookmarks: 'chengzi://bookmarks', history: 'chengzi://history', downloads: 'chengzi://downloads', extensions: 'chengzi://extensions',
  notes: 'chengzi://notes', settings: 'chengzi://settings', appearance: 'chengzi://settings/appearance', search: 'chengzi://settings/search',
  privacy: 'chengzi://settings/privacy', translation: 'chengzi://settings/translation',
  passwords: 'chengzi://settings/passwords', tabs: 'chengzi://settings/tabs', model: 'chengzi://settings/model',
  design: 'chengzi://design', about: 'chengzi://about', newtab: 'chengzi://newtab'
} as const
export type InternalPage = keyof typeof internalPages
export type SettingsSection = Exclude<InternalPage, ManagementPage | 'newtab'>

/** 把 `chengzi://…` 解析成内部页面；不是内部页面时返回 undefined。 */
export function internalPage(raw: string) {
  const value = raw.trim().toLowerCase().replace(/\/+$/, '')
  const key = (Object.keys(internalPages) as InternalPage[]).find(name => internalPages[name] === value)
  if (!key || key === 'newtab') return
  if (Object.hasOwn(pageTitles, key)) return { page: key } as
    { page: ManagementPage; section?: SettingsSection }
  return { page: 'settings', section: key as SettingsSection } as
    { page: ManagementPage; section?: SettingsSection }
}

/** 把 `chengzi://…` 规范成应用内页面地址；不是应用内页面时返回 undefined。 */
export function internalPageAddress(raw: string) {
  const target = internalPage(raw)
  return target && internalPages[target.section ?? target.page]
}

export interface Download {
  id: string
  name: string
  host: string
  time: number
  received: number
  total: number
  status: 'progressing' | 'paused' | 'interrupted' | 'cancelled' | 'completed'
}

export type ExtraAction =
  | { type: 'manage'; page: ManagementPage }
  | { type: 'clear-downloads' }
  | { type: 'clear-history' }
  | { type: 'download'; id: string; operation: 'cancel' | 'pause' | 'resume' | 'reveal' | 'forget' }
