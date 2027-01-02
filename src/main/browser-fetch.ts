import { constants, createReadStream, createWriteStream } from 'node:fs'
import { copyFile, link, mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { once } from 'node:events'
import { net, type Session } from 'electron'

/**
 * 主进程侧的文件下载。
 *
 * 页面里的 `<a download>` 会被「无用户手势」策略拦掉，而 `webContents.downloadURL`
 * 又不带页面上下文（CDN 因缺 Referer 返回 403）。这里改用 `net.request`：
 * `useSessionCookies` 复用该网页的 Cookie，`referrer` 由主进程显式指定，
 * 请求头因此和页面自己发起时一致，同时不依赖任何用户手势。
 *
 * 注意 `ses.fetch()` 不能替代：它把 Referer 当普通请求头时会触发 Chromium 的
 * 「invalid referrer」直接取消，只有 `net.request` 的 `referrer` 选项可用。
 */

export interface FetchOptions {
  url: string
  /** 当前页面地址，作为 Referer 发送；必须是 http(s) */
  referer?: string
  /** 下载文件保存目录 */
  directory: string
  /** 覆盖文件名；默认取网址最后一段 */
  name?: string
  /** 分片并发数，1 表示单连接 */
  connections?: number
  signal: AbortSignal
  onProgress?: (received: number, total: number) => void
}

export interface FetchResult {
  path: string
  name: string
  bytes: number
  total: number
  ms: number
  connections: number
  contentType?: string
}

/** 单文件上限，与媒体工具的 4 GiB 限制保持一致。 */
const maxBytes = 4 * 1024 ** 3
/** 小于这个体积不值得分段，单连接反而更快。 */
const segmentFloor = 4 * 1024 * 1024
const maxConnections = 8

interface Headers { [key: string]: string[] | undefined }

/** Electron 的响应头键名大小写不保证，取值时统一小写比较。 */
function first(headers: Headers, name: string) {
  const wanted = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== wanted) continue
    return Array.isArray(value) ? value[0] : value
  }
}

interface Opened {
  status: number
  headers: Headers
  body: Electron.IncomingMessage
}

/** 打开一个流式响应。调用方负责读完或销毁它。 */
function open(ses: Session, options: {
  url: string; referer?: string; range?: string; signal: AbortSignal
}): Promise<Opened> {
  return new Promise((resolve, reject) => {
    if (options.signal.aborted) return reject(new Error('已取消'))
    const request = net.request({
      method: 'GET',
      url: options.url,
      session: ses,
      useSessionCookies: true,
      ...(options.referer ? { referrer: options.referer, referrerPolicy: 'unsafe-url' as const } : {})
    })
    let settled = false
    const stop = () => {
      if (settled) return
      settled = true
      options.signal.removeEventListener('abort', abort)
      try { request.abort() } catch { /* 已经结束 */ }
      reject(new Error('已取消'))
    }
    const abort = () => stop()
    options.signal.addEventListener('abort', abort, { once: true })
    request.setHeader('Accept', '*/*')
    if (options.range) request.setHeader('Range', options.range)
    // Referer 必须同时走两条路：`referrer` 选项负责通过 Chromium 的
    // 「invalid referrer」校验，`setHeader` 才真正把它发出去。只给选项时
    // 服务端收不到 Referer（实测），只给 header 会被直接取消。
    if (options.referer) request.setHeader('Referer', options.referer)
    request.on('response', response => {
      if (settled) { discard(response); return }
      settled = true
      options.signal.removeEventListener('abort', abort)
      resolve({ status: response.statusCode, headers: response.headers as Headers, body: response })
    })
    request.on('error', error => {
      if (settled) return
      settled = true
      options.signal.removeEventListener('abort', abort)
      reject(new Error(`下载请求失败：${error.message}`))
    })
    request.end()
  })
}

interface Counter {
  received: number
  total: number
  report: (received: number, total: number) => void
}

/** Electron 的 IncomingMessage 类型没声明 destroy，但它继承自 Node 的 Readable。 */
function discard(body: Electron.IncomingMessage) {
  const stream = body as unknown as { destroy?: () => void; resume?: () => void }
  try { stream.destroy?.() } catch { /* 已经结束 */ }
  try { stream.resume?.() } catch { /* 已经结束 */ }
}

/** 把响应体写进文件，同时累计进度。 */
async function drain(body: Electron.IncomingMessage, file: string, counter: Counter, signal: AbortSignal) {
  const output = createWriteStream(file, { flags: 'wx', mode: 0o600 })
  let last = 0
  try {
    for await (const chunk of body as unknown as AsyncIterable<Buffer>) {
      signal.throwIfAborted()
      counter.received += chunk.length
      if (counter.received > maxBytes) throw new Error('文件超过 4 GiB 上限')
      const now = Date.now()
      if (now - last > 400) {
        last = now
        counter.report(counter.received, counter.total)
      }
      if (!output.write(chunk)) await once(output, 'drain')
    }
    output.end()
    await once(output, 'close')
  } catch (error) {
    output.destroy()
    throw error
  }
}

/** `bytes 0-0/12345` 或 `bytes 100-199/*` 里的总长度。 */
function totalFrom(range: string | undefined) {
  const value = /\/(\d+)\s*$/.exec(range ?? '')?.[1]
  return value ? Number(value) : 0
}

const extensions: Record<string, string> = {
  'video/mp4': '.mp4', 'video/webm': '.webm', 'video/x-matroska': '.mkv',
  'audio/mp4': '.m4a', 'audio/mpeg': '.mp3', 'audio/aac': '.aac',
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif',
  'application/pdf': '.pdf', 'application/zip': '.zip'
}

function fileName(url: string, name: string | undefined, contentType: string | undefined) {
  const raw = name?.trim() || (() => {
    try { return decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? '') }
    catch { return '' }
  })()
  let safe = basename(raw || '下载文件')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 120)
  if (!safe) safe = '下载文件'
  const mime = (contentType ?? '').split(';')[0].trim().toLowerCase()
  if (!/\.[a-z0-9]{1,6}$/i.test(safe) && extensions[mime]) safe += extensions[mime]
  return safe
}

async function publishDownload(directory: string, name: string, temporary: string) {
  const extension = /\.[^./\\]+$/.exec(name)?.[0] ?? ''
  const stem = extension ? name.slice(0, -extension.length) : name
  for (let index = 1; index < 1000; index++) {
    const candidate = join(directory, index === 1 ? name : `${stem} (${index})${extension}`)
    try {
      await link(temporary, candidate).catch(error => {
        if (!['EPERM', 'ENOTSUP', 'ENOSYS'].includes(error.code)) throw error
        return copyFile(temporary, candidate, constants.COPYFILE_EXCL)
      })
      return candidate
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  throw new Error('下载目录中同名文件过多')
}

/**
 * 下载一个网址到本地并等它落盘。支持 Range 分段并发，单连接也能跑。
 * 任何分片失败都会退回整段单连接重下，避免留下半截文件。
 */
export async function fetchToFile(ses: Session, options: FetchOptions): Promise<FetchResult> {
  const started = Date.now()
  const { signal } = options
  signal.throwIfAborted()
  await mkdir(options.directory, { recursive: true, mode: 0o700 })
  let last = 0
  const report = (received: number, total: number) => {
    const now = Date.now()
    if (now - last < 300 && received !== total) return
    last = now
    options.onProgress?.(received, total)
  }

  // 先探一次：拿到总长度、是否支持分段、内容类型
  const probe = await open(ses, { url: options.url, referer: options.referer, range: 'bytes=0-0', signal })
  const contentType = first(probe.headers, 'content-type')
  let total = totalFrom(first(probe.headers, 'content-range'))
  const ranged = probe.status === 206 && total > 0
  if (!ranged) total = Number(first(probe.headers, 'content-length') ?? 0) || 0
  discard(probe.body)
  if (probe.status >= 400) throw new Error(`下载失败：HTTP ${probe.status}`)
  if (total > maxBytes) throw new Error('文件超过 4 GiB 上限')

  const name = fileName(options.url, options.name, contentType)
  // 不让并发下载或清理分片触碰下载目录中的同名文件。
  const staging = await mkdtemp(join(options.directory, '.chengzi-'))
  const path = join(staging, 'download')
  const counter: Counter = { received: 0, total, report }
  const wanted = Math.max(1, Math.min(maxConnections, Math.floor(options.connections ?? 4)))
  const parts = ranged && total >= segmentFloor && wanted > 1 ? wanted : 1

  const attempt = async (connections: number) => {
    if (connections === 1) {
      const response = await open(ses, { url: options.url, referer: options.referer, signal })
      if (response.status >= 400) {
        discard(response.body)
        throw new Error(`下载失败：HTTP ${response.status}`)
      }
      try {
        await drain(response.body, path, counter, signal)
      } catch (error) {
        await rm(path, { force: true })
        throw error
      }
      return
    }
    const size = Math.ceil(total / connections)
    const chunks: string[] = []
    try {
      await Promise.all(Array.from({ length: connections }, async (_, index) => {
        const start = index * size
        const end = Math.min(total, start + size) - 1
        if (start > end) return
        const response = await open(ses, {
          url: options.url, referer: options.referer, range: `bytes=${start}-${end}`, signal
        })
        if (response.status !== 206) {
          discard(response.body)
          throw new Error(`分片下载不支持（HTTP ${response.status}）`)
        }
        const part = `${path}.part${index}`
        chunks[index] = part
        await drain(response.body, part, counter, signal)
        const written = await stat(part).then(info => info.size, () => 0)
        if (written !== end - start + 1) throw new Error('分片长度不符，改用单连接重下')
      }))
      const output = createWriteStream(path, { flags: 'wx', mode: 0o600 })
      try {
        for (const part of chunks) {
          const input = createReadStream(part)
          for await (const chunk of input) {
            if (!output.write(chunk)) await once(output, 'drain')
          }
        }
        output.end()
        await once(output, 'close')
      } catch (error) {
        output.destroy()
        await rm(path, { force: true })
        throw error
      }
    } finally {
      await Promise.all(chunks.filter(Boolean).map(part => rm(part, { force: true })))
    }
  }

  try {
    try {
      await attempt(parts)
    } catch (error) {
      signal.throwIfAborted()
      if (parts === 1) throw error
      // 分段失败（CDN 限速/忽略 Range）时退回单连接，进度从头算
      counter.received = 0
      await attempt(1)
    }

    const info = await stat(path).catch(() => null)
    if (!info) throw new Error('下载结束但文件不存在')
    report(info.size, info.size)
    const saved = await publishDownload(options.directory, name, path)
    return {
      path: saved, name: basename(saved), bytes: info.size, total: total || info.size,
      ms: Date.now() - started, connections: parts, contentType
    }
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}
