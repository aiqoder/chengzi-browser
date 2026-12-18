import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import type { Session, WebContents } from 'electron'
import { playerHome } from '../shared/addresses'
import { locate, environment } from './ffmpeg'
import { playerPage } from './player-page'
import { guardedSpawn } from './system-paths'

const mime: Record<string, string> = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.ogv': 'video/ogg',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.wav': 'audio/wav',
  '.aac': 'audio/aac', '.opus': 'audio/ogg'
}

// Count chunks, not bytes, when adapting Node streams to the protocol response.
function streamBody(stream: Readable) {
  return Readable.toWeb(stream, { strategy: { highWaterMark: 4 } }) as ReadableStream<Uint8Array>
}

async function localMedia(path: string, request: Request) {
  const file = await stat(path)
  if (!file.isFile()) return Response.error()
  const { size } = file
  const range = request.headers.get('range')
  const match = range?.match(/^bytes=(\d+)-(\d*)$/)
  const start = Number(match?.[1] ?? 0)
  const end = Math.min(size - 1, match?.[2] ? Number(match[2]) : size - 1)
  if (start > end || (range && !match)) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
  }
  const body = createReadStream(path, { start, end, signal: request.signal })
  return new Response(streamBody(body), {
    status: range ? 206 : 200,
    headers: {
      'Content-Type': mime[extname(path).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': String(end - start + 1), 'Accept-Ranges': 'bytes',
      ...(range && { 'Content-Range': `bytes ${start}-${end}/${size}` })
    }
  })
}

// Registered only on the player's isolated session. Requests cannot select an arbitrary file or URL.
export function bindPlayer(ses: Session, address: string) {
  const source = new URL(address).searchParams.get('url')
  const local = source?.startsWith('file:') ? fileURLToPath(source) : undefined
  let stop: (() => void) | undefined
  let disposed = false
  ses.protocol.handle('chengzi', async request => {
    const url = new URL(request.url)
    if (url.href === address) {
      stop?.()
      return new Response(playerPage, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })
    }
    if (!source || request.method !== 'GET' || !url.href.startsWith(playerHome)) return Response.error()
    try {
      if (local && url.pathname === '/local') return await localMedia(local, request)
      if (url.pathname !== '/stream') return Response.error()
      const seconds = Number(url.searchParams.get('start'))
      if (!Number.isFinite(seconds) || seconds < 0) return Response.error()
      const binary = await locate('ffmpeg')
      if (!binary || disposed || request.signal.aborted) return Response.error()
      stop?.()
      // Network playlists cannot open files. Local playlists cannot make network requests.
      const child = guardedSpawn(binary, [
        '-nostdin', '-loglevel', 'error', '-protocol_whitelist', local ? 'file,crypto' : 'https,http,tcp,tls,crypto',
        ...(!local ? ['-rw_timeout', '20000000'] : []),
        ...(seconds ? ['-ss', String(seconds)] : []), '-i', local ?? source,
        '-map', '0:v:0?', '-map', '0:a:0?', '-sn', '-dn', '-c:v', 'libx264', '-preset', 'veryfast',
        '-tune', 'zerolatency', '-fps_mode', 'vfr', '-pix_fmt', 'yuv420p', '-g', '48', '-c:a', 'aac', '-ac', '2',
        '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '1000000', '-f', 'mp4', 'pipe:1'
      ], { stdio: ['ignore', 'pipe', 'pipe'], env: environment(), windowsHide: true })
      const kill = () => { if (child.exitCode === null && !child.killed) child.kill('SIGKILL') }
      stop = kill
      request.signal.addEventListener('abort', kill, { once: true })
      child.stderr.resume()
      child.once('error', error => child.stdout.destroy(error))
      child.stdout.once('close', kill)
      child.once('close', () => {
        request.signal.removeEventListener('abort', kill)
        if (stop === kill) stop = undefined
      })
      return new Response(streamBody(child.stdout), {
        headers: { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store', 'Accept-Ranges': 'none' }
      })
    } catch { return Response.error() }
  })
  return () => {
    disposed = true
    stop?.()
    ses.protocol.unhandle('chengzi')
  }
}

export async function controlPlayer(wc: WebContents, action: string, value: string) {
  if (!['status', 'play', 'pause', 'seek', 'mute', 'unmute', 'volume', 'rate'].includes(action)) {
    throw new Error('不支持的播放器操作')
  }
  const n = Number(value)
  if (['seek', 'volume', 'rate'].includes(action) && (!value.trim() || !Number.isFinite(n) || n < 0 ||
      action === 'volume' && n > 1 || action === 'rate' && (n < 0.25 || n > 4))) {
    throw new Error('请提供有效的秒数、音量（0–1）或倍速（0.25–4）')
  }
  return wc.executeJavaScript(`window.controlPlayer(${JSON.stringify(action)}, ${JSON.stringify(n)})`, true)
}
