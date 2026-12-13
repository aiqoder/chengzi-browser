import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { defaultProfile, profileColors } from '../shared/browser-extra'
import type { BrowserState } from '../shared/types'

export type Profile = BrowserState['profiles'][number] & { createdAt: number; lastUsedAt: number }
export const persistentId = /^p_[a-z0-9_]{1,64}$/
export const validColor = (value: unknown): value is string =>
  typeof value === 'string' && /^#[\da-f]{6}$/i.test(value)

export function partitionName(id: string): string {
  if (persistentId.test(id)) return `persist:czprofile-${id}`
  if (/^private_[a-z0-9_]{1,64}$/.test(id)) return `czprofile-${id}-eph`
  throw new Error('无效的账号空间标识')
}

export function atomicWrite(file: string, data: unknown): void {
  const temporary = `${file}.tmp`
  writeFileSync(temporary, JSON.stringify(data), { mode: 0o600 })
  renameSync(temporary, file)
}

// Chromium can keep files open or recreate a partition until process exit.
// Retry explicitly deleted IDs before any session opens on the next startup.
export function removePartition(file: string, id: string): boolean {
  if (!persistentId.test(id) || id === defaultProfile) return false
  const parent = join(dirname(file), 'Partitions')
  try {
    if (!lstatSync(parent).isDirectory()) return false
    rmSync(join(parent, `czprofile-${id}`), { recursive: true, force: true })
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
  }
}

export function restoreProfiles(file: string, legacy?: BrowserState['profiles']) {
  let registry: {
    version: number; profiles: (Profile & { ephemeral?: boolean })[]
    lastProfileId: string; pendingDeletes?: string[]; cleanShutdown?: boolean
  } | undefined
  try {
    registry = JSON.parse(readFileSync(join(dirname(file), 'profiles.json'), 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('无法读取账号空间，尝试从标签备份恢复')
  }
  if (registry && registry.version !== 1) throw new Error('账号空间格式不兼容，请升级浏览器')
  // Before v1, tabs.json was the only source of profile IDs. Keep their partitions intact.
  const source: (Partial<Profile> & { ephemeral?: boolean })[] | undefined =
    Array.isArray(registry?.profiles) ? registry.profiles : legacy
  const profiles: Profile[] = []
  if (Array.isArray(source)) {
    for (const p of source) {
      if (typeof p?.id !== 'string' || !persistentId.test(p.id) || p.private || p.ephemeral) continue
      if (typeof p.name !== 'string' || !p.name.trim() || profiles.some(x => x.id === p.id)) continue
      profiles.push({
        id: p.id, name: p.name.trim().slice(0, 40),
        color: validColor(p.color) ? p.color : profileColors[profiles.length % profileColors.length],
        createdAt: Number.isSafeInteger(p.createdAt) ? p.createdAt! : 0,
        lastUsedAt: Number.isSafeInteger(p.lastUsedAt) ? p.lastUsedAt! : 0
      })
    }
  }
  if (!profiles.some(p => p.id === defaultProfile)) {
    profiles.unshift({ id: defaultProfile, name: '默认', color: profileColors[0], createdAt: 0, lastUsedAt: 0 })
  }
  const pending: string[] = []
  if (Array.isArray(registry?.pendingDeletes)) {
    for (const id of registry.pendingDeletes) {
      if (typeof id === 'string' && persistentId.test(id) && !profiles.some(p => p.id === id) &&
          !removePartition(file, id)) pending.push(id)
    }
  }
  const last = profiles.find(p => p.id === registry?.lastProfileId)?.id ?? defaultProfile
  return { profiles, last, pending, unclean: registry?.cleanShutdown === false }
}

export function saveProfiles(file: string, all: Profile[], pendingDeletes: string[], cleanShutdown = false): void {
  const profiles = all.filter(p => !p.private && persistentId.test(p.id)).map(p => ({ ...p, ephemeral: false }))
  const lastProfileId = profiles.reduce((a, b) => a.lastUsedAt >= b.lastUsedAt ? a : b).id
  atomicWrite(join(dirname(file), 'profiles.json'), {
    version: 1, profiles, lastProfileId, pendingDeletes, cleanShutdown
  })
}
