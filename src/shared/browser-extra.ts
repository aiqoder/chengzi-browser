export const defaultProfile = 'p_default'
export const profileColors = ['#6d8bff', '#1da480', '#ec8542', '#b171d3', '#cf5780', '#339dc5']
export const isPrivate = (id: string) => id.startsWith('private_')

export const pageTitles = {
  bookmarks: '书签管理器', history: '历史记录', downloads: '下载记录', settings: '设置'
}
export type ManagementPage = keyof typeof pageTitles

/**
 * 应用内页面地址。只在地址栏和应用界面里解释，永远不会作为网站加载；
 * 地址形如 chengzi://downloads，是应用内的页面标识，不是网页。
 */
export const internalPages = {
  bookmarks: 'chengzi://bookmarks', history: 'chengzi://history', downloads: 'chengzi://downloads',
  settings: 'chengzi://settings', appearance: 'chengzi://settings/appearance', search: 'chengzi://settings/search',
  profiles: 'chengzi://settings/profiles', model: 'chengzi://settings/model',
  design: 'chengzi://design', about: 'chengzi://about', newtab: 'chengzi://newtab'
} as const
export type InternalPage = keyof typeof internalPages
export type SettingsSection = Exclude<InternalPage, ManagementPage | 'newtab'>

/** 把 `chengzi://…` 解析成内部页面；不是内部页面时返回 undefined。 */
export function internalPage(raw: string) {
  const value = raw.trim().toLowerCase().replace(/\/+$/, '')
  const key = (Object.keys(internalPages) as InternalPage[]).find(name => internalPages[name] === value)
  if (!key || key === 'newtab') return
  if (key === 'bookmarks' || key === 'history' || key === 'downloads') return { page: key } as
    { page: ManagementPage; section?: SettingsSection }
  return { page: 'settings', section: key as SettingsSection } as
    { page: ManagementPage; section?: SettingsSection }
}

export interface Download {
  id: string
  profile: string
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
  | { type: 'create-profile'; name: string; color: string; private: boolean }
  | { type: 'edit-profile'; id: string; name: string; color: string }
  | { type: 'clear-profile' | 'delete-profile'; id: string; confirmed: true }
  | { type: 'copy-to-profile'; tab: string; profile: string }
  | { type: 'clear-history'; profile?: string }
  | { type: 'download'; id: string; operation: 'cancel' | 'pause' | 'resume' | 'reveal' | 'forget' }
