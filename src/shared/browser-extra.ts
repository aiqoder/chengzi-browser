export const defaultProfile = 'p_default'
export const profileColors = ['#6d8bff', '#1da480', '#ec8542', '#b171d3', '#cf5780', '#339dc5']
export const isPrivate = (id: string) => id.startsWith('private_')

export const pageTitles = {
  bookmarks: '书签管理器', history: '历史记录', downloads: '下载记录', settings: '设置'
}
export type ManagementPage = keyof typeof pageTitles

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
