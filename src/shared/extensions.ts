export type ExtensionSource = 'store' | 'crx' | 'zip' | 'folder'

export interface ExtensionItem {
  id: string
  name: string
  version: string
  description: string
  source: ExtensionSource
  manifestVersion: number
  permissions: string[]
  warnings: string[]
  icon?: string
  enabled: boolean
  pinned: boolean
  options: boolean
  action: boolean
  title?: string
  badge?: string
  badgeColor?: string
  disabled?: boolean
  error?: string
}

export type ExtensionChange =
  | { type: 'install'; source: 'folder' | 'archive' }
  | { type: 'store'; value: string }
  | { type: 'toggle' | 'reload' | 'update' | 'remove' | 'pin' | 'options' | 'run'; id: string }
