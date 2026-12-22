export const permissionLabels = {
  geolocation: '位置信息',
  camera: '摄像头',
  microphone: '麦克风',
  notifications: '通知',
  'clipboard-read': '读取剪贴板'
}
export type SitePermission = keyof typeof permissionLabels

export interface PrivacySettings {
  rememberHistory: boolean
  grants: Record<string, SitePermission[]>
}

export type PrivacyAction =
  | { type: 'remember-history'; enabled: boolean }
  | { type: 'site-permission'; origin: string; documentId: string; permission: SitePermission; enabled: boolean }
  | { type: 'reset-permissions'; origin: string }
  | { type: 'clear-origin'; origin: string; documentId: string; confirmed: true }
  | { type: 'clear-browsing-data'; data: 'cache' | 'storage' | 'passwords'; confirmed: true }

export function canGrant(origin: string) {
  const url = URL.parse(origin)
  return !!url && url.origin === origin && (url.protocol === 'https:' ||
    (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
}
