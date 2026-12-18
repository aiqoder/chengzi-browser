import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream, createWriteStream } from 'node:fs'
import { access, lstat, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { readManifest, type PackageInfo } from './release'

export const releases = 'https://github.com/aiqoder/chengzi-browser/releases'

function sources() {
  const proxy = process.env.CHENGZI_GITHUB_PROXY?.trim()
  if (proxy === 'off') return ['']
  if (!proxy) return ['', 'https://ghfast.top/', 'https://gh-proxy.com/']
  const url = new URL(proxy)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new Error('请设置有效的 HTTPS 代理前缀')
  return [url.href.replace(/\/?$/, '/'), '']
}

async function fromRelease<T>(path: string, maxBytes: number, signal: AbortSignal,
  consume: (body: AsyncIterable<Uint8Array>) => Promise<T>, prefixes: string[]) {
  for (const prefix of prefixes) {
    signal.throwIfAborted()
    const controller = new AbortController()
    const timeout = maxBytes <= 65536 ? 8000 : 30000
    const timer = setTimeout(() => controller.abort(), timeout)
    try {
      const response = await fetch(`${prefix}${releases}/${path}`, {
        signal: AbortSignal.any([signal, controller.signal]), credentials: 'omit', cache: 'no-store'
      })
      if (response.status !== 200 || !response.body || !response.url.startsWith('https:') ||
          Number(response.headers.get('content-length')) > maxBytes) continue
      const reader = response.body.getReader()
      async function* chunks() {
        let bytes = 0
        while (true) {
          const { done, value } = await reader.read()
          if (done) return
          timer.refresh()
          bytes += value.length
          if (bytes > maxBytes) throw new Error('更新文件过大')
          yield value
        }
      }
      return await consume(chunks())
    } catch {
      // A proxy can return an HTML error page with status 200. Retry verification failures too.
      signal.throwIfAborted()
    } finally {
      clearTimeout(timer)
      controller.abort()
    }
  }
  throw new Error('无法获取或验证更新，请检查网络及代理设置。')
}

export async function latest(signal: AbortSignal) {
  const prefixes = sources()
  const manifest = (order: string[], abort: AbortSignal) =>
    fromRelease('latest/download/update.json', 65536, abort, async body => {
      const chunks = []
      for await (const chunk of body) chunks.push(chunk)
      return readManifest(Buffer.concat(chunks).toString(), `${process.platform}-${process.arch}`)
    }, order)
  if (process.env.CHENGZI_GITHUB_PROXY?.trim()) return { ...await manifest(prefixes, signal), prefixes }

  // 仅对小清单竞速。直连较慢时启动镜像，安装包只从签名验证通过的最快线路开始下载。
  const race = new AbortController()
  const abort = AbortSignal.any([signal, race.signal])
  try {
    return await Promise.any(prefixes.map(async (prefix, index) => {
      if (index) await delay(index * 600, undefined, { signal: abort })
      const data = await manifest([prefix], abort)
      return { ...data, prefixes: [prefix, ...prefixes.filter(other => other !== prefix)] }
    }))
  } finally { race.abort() }
}

async function cacheDirectory(home: string) {
  const dir = join(home, 'updates')
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    if (!(await lstat(dir)).isDirectory()) throw new Error('无效的更新目录')
    await access(dir, constants.W_OK)
    return dir
  } catch {
    return mkdtemp(join(tmpdir(), 'chengzi-updates-'))
  }
}

export async function verified(path: string, file: PackageInfo) {
  const stat = await lstat(path)
  if (!stat.isFile() || stat.size !== file.size) return false
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex') === file.sha256
}

export async function download(home: string, version: string, file: PackageInfo,
  signal: AbortSignal, progress: (percent: number) => void, prefixes = sources()) {
  const path = join(await cacheDirectory(home), file.name)
  if (await verified(path, file).catch(() => false)) return path
  return fromRelease(`download/v${version}/${file.name}`, file.size, signal, async body => {
    const temp = `${path}.${randomUUID()}.part`
    try {
      const output = createWriteStream(temp, { flags: 'wx', mode: 0o600 })
      let bytes = 0
      let percent = -1
      async function* track() {
        for await (const chunk of body) {
          bytes += chunk.length
          const value = Math.floor(bytes * 100 / file.size)
          if (percent !== value) progress(percent = value)
          yield chunk
        }
      }
      await pipeline(track(), output, { signal })
      if (!await verified(temp, file)) throw new Error('更新包校验失败')
      await rename(temp, path)
      return path
    } finally {
      await rm(temp, { force: true })
    }
  }, prefixes)
}
