import { generateKeyPairSync } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { crc32 } from 'node:zlib'
import type { Readable } from 'node:stream'
import * as yauzl from 'yauzl'
import { storeDetailId, storePattern } from '../../shared/webstore'
import type { ExtensionSource } from '../../shared/extensions'
import { extensionId, verifyCrx } from './crx'

// The published DefinitelyTyped declarations still describe yauzl 2.
declare module 'yauzl' {
  function fromBufferPromise(data: Buffer, options: Options): Promise<ZipFile>
  interface ZipFile {
    eachEntry(): AsyncIterable<Entry>
    openReadStreamPromise(entry: Entry): Promise<Readable>
  }
}

const maxPackage = 100 * 1024 * 1024
const maxExpanded = 300 * 1024 * 1024
const maxFiles = 20000

export function webStoreId(value: string) {
  const raw = value.trim()
  if (storePattern.test(raw)) return raw
  const id = storeDetailId(raw)
  if (id) return id
  throw new Error('请输入 Chrome 应用商店详情页链接或 32 位扩展 ID')
}

async function download(id: string, signal: AbortSignal) {
  const url = new URL('https://clients2.google.com/service/update2/crx')
  url.search = new URLSearchParams({
    response: 'redirect', prodversion: process.versions.chrome, acceptformat: 'crx3',
    x: 'id=' + webStoreId(id) + '&installsource=ondemand&uc'
  }).toString()
  const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]) })
    .catch(() => { throw new Error('无法连接 Chrome 应用商店，请检查网络或导入本地安装包') })
  if (!response.ok || !response.body) throw new Error('商店下载失败，请检查网络和扩展 ID')
  const chunks: Uint8Array[] = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.length
    if (bytes > maxPackage) throw new Error('安装包超过 100 MB')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function checkPath(name: string) {
  const parts = name.split('/')
  if (parts.length > 32 || parts.some(p => !p || /[. ]$|[\\:\0]|\.asar$/i.test(p) ||
    /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p))) throw new Error('扩展包含不安全的文件路径')
}

async function extract(archive: Buffer, root: string) {
  const zip = await yauzl.fromBufferPromise(archive, { lazyEntries: true, strictFileNames: true })
  try {
    let bytes = 0
    if (zip.entryCount > maxFiles) throw new Error('扩展文件过多')
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName
      checkPath(name.replace(/\/$/, ''))
      if ((entry.externalFileAttributes >>> 16 & 0xf000) === 0xa000 || entry.isEncrypted()) {
        throw new Error('不支持符号链接或加密文件')
      }
      if (name.endsWith('/') || /^(?:__MACOSX|_metadata)\//.test(name)) continue
      bytes += entry.uncompressedSize
      if (bytes > maxExpanded) throw new Error('解压后超过 300 MB')
      const target = join(root, name)
      await mkdir(dirname(target), { recursive: true })
      const stream = await zip.openReadStreamPromise(entry)
      let crc = 0
      stream.on('data', chunk => { crc = crc32(chunk, crc) })
      await pipeline(stream, createWriteStream(target, { flags: 'wx', mode: 0o600 }))
      if (crc !== entry.crc32) throw new Error('扩展文件校验失败')
    }
  } finally { zip.close() }
}

async function copyFolder(from: string, root: string) {
  const inside = relative(from, root)
  if ((!inside.startsWith('..' + sep) && !isAbsolute(inside)) || !(await lstat(from)).isDirectory() ||
    !(await lstat(join(from, 'manifest.json')).catch(() => null))?.isFile()) {
    throw new Error('请选择独立的扩展目录，根目录中应包含 manifest.json')
  }
  let count = 0
  let bytes = 0
  async function copy(path: string) {
    for (const name of await readdir(join(from, path))) {
      if (['.git', '_metadata', '.DS_Store'].includes(name)) continue
      const file = path + name
      checkPath(file)
      const src = join(from, file)
      const dest = join(root, file)
      const stat = await lstat(src)
      if (++count > maxFiles || (bytes += stat.size) > maxExpanded) throw new Error('扩展目录过大')
      if (stat.isDirectory()) {
        await mkdir(dest)
        await copy(file + '/')
      } else if (stat.isFile()) {
        await writeFile(dest, await readFile(src), { flag: 'wx', mode: 0o600 })
      } else throw new Error('扩展目录中不能包含符号链接或特殊文件')
    }
  }
  await copy('')
}

export async function preparePackage(root: string, source: ExtensionSource, path: string, signal: AbortSignal, oldKey?: string) {
  let publicKey: Buffer | undefined
  if (source === 'folder') {
    await copyFolder(path, root)
  } else {
    if (source !== 'store' && (await lstat(path)).size > maxPackage) throw new Error('安装包超过 100 MB')
    const file = source === 'store' ? await download(path, signal) : await readFile(path)
    if (source === 'zip') await extract(file, root)
    else {
      const crx = verifyCrx(file, source === 'store' ? path : undefined)
      publicKey = crx.key
      await extract(crx.archive, root)
    }
  }
  signal.throwIfAborted()
  const file = join(root, 'manifest.json')
  const info = await lstat(file).catch(() => null)
  if (!info?.isFile()) throw new Error('请确保根目录包含 manifest.json')
  if (info.size > 1024 * 1024) throw new Error('manifest.json 过大')
  const manifest = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
  if (![2, 3].includes(manifest?.manifest_version) || typeof manifest.name !== 'string' ||
    typeof manifest.version !== 'string' || !/^\d+(?:\.\d+){0,3}$/.test(manifest.version) || manifest.theme || manifest.app) {
    throw new Error('仅支持带有效清单的 Chrome 浏览器扩展')
  }
  // Unsigned packages get an independent identity, preserved across local refreshes.
  publicKey ??= oldKey ? Buffer.from(oldKey, 'base64') :
    generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ type: 'spki', format: 'der' })
  manifest.key = publicKey.toString('base64')
  await writeFile(file, JSON.stringify(manifest))
  return { manifest, id: extensionId(publicKey) }
}
