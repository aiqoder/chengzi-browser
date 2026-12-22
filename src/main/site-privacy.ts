import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Session, WebContents } from 'electron'
import { canGrant, permissionLabels, type PrivacySettings, type SitePermission } from '../shared/privacy'
import { atomicWrite, httpUrl } from './browser-store'

function validPermission(value: unknown): value is SitePermission {
  return typeof value === 'string' && Object.hasOwn(permissionLabels, value)
}

export class SitePrivacy {
  private readonly file: string
  private value: PrivacySettings = { rememberHistory: true, grants: {} }

  constructor(directory: string) {
    this.file = join(directory, 'privacy.json')
    try {
      const saved = JSON.parse(readFileSync(this.file, 'utf8'))
      this.value.rememberHistory = saved.rememberHistory !== false
      for (const [origin, list] of Object.entries(saved.grants ?? {})) {
        if (!canGrant(origin) || !Array.isArray(list)) continue
        const permissions = [...new Set(list.filter(validPermission))]
        if (permissions.length) this.value.grants[origin] = permissions
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('无法读取隐私设置')
    }
  }

  get settings() { return this.value }

  private save(next: PrivacySettings) {
    atomicWrite(this.file, next)
    this.value = next
  }

  rememberHistory(enabled: boolean) {
    if (typeof enabled !== 'boolean') throw new Error('历史记录设置无效')
    this.save({ ...this.value, rememberHistory: enabled })
  }

  change(origin: string, permission: SitePermission, enabled: boolean) {
    if (!canGrant(origin) || !validPermission(permission) || typeof enabled !== 'boolean') {
      throw new Error('网站权限设置无效')
    }
    const list = new Set(this.value.grants[origin])
    if (enabled) list.add(permission)
    else list.delete(permission)
    if (!list.size) return this.reset(origin)
    this.save({ ...this.value, grants: { ...this.value.grants, [origin]: [...list] } })
  }

  reset(origin: string) {
    if (!Object.hasOwn(this.value.grants, origin)) return
    const grants = { ...this.value.grants }
    delete grants[origin]
    this.save({ ...this.value, grants })
  }

  bind(session: Session, available: (wc: WebContents) => boolean) {
    // 只有普通标签的顶层文档可使用授权，不能从嵌入页或后台任务继承。
    const allowed = (wc: WebContents | null, permission: string, main: boolean,
      urls: (string | undefined)[], media?: string[]) => {
      if (!wc || wc.isDestroyed() || !main || !available(wc)) return false
      const url = httpUrl(wc.getURL())
      if (!url) return false
      const origin = new URL(url).origin
      if (wc.mainFrame.origin !== origin) return false
      const list = this.value.grants[origin]
      if (!list || !urls.every(raw => raw && httpUrl(raw) && new URL(raw).origin === origin)) return false
      if (permission === 'media') {
        return !!media?.length && media.every(kind =>
          kind === 'video' ? list.includes('camera') : kind === 'audio' && list.includes('microphone'))
      }
      if (permission === 'geolocation-approximate') return list.includes('geolocation')
      return validPermission(permission) && list.includes(permission)
    }
    session.setPermissionCheckHandler((wc, permission, origin, details) =>
      allowed(wc, permission, details.isMainFrame, [origin, details.requestingUrl ?? origin, details.securityOrigin ?? origin],
        details.mediaType ? [details.mediaType] : undefined))
    session.setPermissionRequestHandler((wc, permission, respond, details) => {
      const media = permission === 'media' ? details as Electron.MediaAccessPermissionRequest : undefined
      respond(allowed(wc, permission, details.isMainFrame,
        [details.requestingUrl, media?.securityOrigin ?? details.requestingUrl], media?.mediaTypes))
    })
  }
}
