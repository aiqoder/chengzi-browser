import { verify } from 'node:crypto'

const publicKey = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAx/uFqH0Hxo5hGMtlJQhlrsWdB/ccPJW8SLnAbSzpvfc=
-----END PUBLIC KEY-----`

export const targets = {
  'darwin-arm64': 'mac-arm64.dmg',
  'darwin-x64': 'mac-x64.dmg',
  'win32-x64': 'win-x64.exe',
  'linux-x64': 'linux-x86_64.AppImage'
}

export interface PackageInfo {
  name: string
  size: number
  sha256: string
}

export function versionParts(version: string) {
  if (typeof version !== 'string' || !/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/.test(version))
    throw new Error('仅支持 x.y.z 正式版')
  return version.split('.').map(Number)
}

export function isNewer(version: string, current: string) {
  const next = versionParts(version)
  const installed = versionParts(current)
  const index = next.findIndex((part, i) => part !== installed[i])
  return index >= 0 && next[index] > installed[index]
}

export function packageName(version: string, target: string) {
  if (!Object.hasOwn(targets, target)) throw new Error('暂不支持当前平台')
  return `chengzi-browser-${version}-${targets[target as keyof typeof targets]}`
}

// Verify the exact signed string before interpreting any version or file metadata.
export function readManifest(text: string, target: string) {
  const { payload, signature } = JSON.parse(text)
  if (typeof payload !== 'string' || typeof signature !== 'string' ||
      !verify(null, Buffer.from(payload), publicKey, Buffer.from(signature, 'base64')))
    throw new Error('更新清单签名无效')
  const { version, files }: { version: string; files: PackageInfo[] } = JSON.parse(payload)
  versionParts(version)
  const name = packageName(version, target)
  const file = files.find(item => item.name === name)
  if (!file || !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > 2 ** 31 ||
      !/^[0-9a-f]{64}$/.test(file.sha256)) throw new Error('找不到匹配的更新包')
  return { version, file }
}
