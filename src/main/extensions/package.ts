import { Script } from 'node:vm'
import { crc32 } from 'node:zlib'
import type { Readable } from 'node:stream'
import * as yauzl from 'yauzl'
import { z } from 'zod'
import { validPattern, type ExtensionItem, type PluginValues, type PluginSetting, type PluginFiles } from '../../shared/extensions'

declare module 'yauzl' {
  function fromBufferPromise(data: Buffer, options: Options): Promise<ZipFile>
  interface ZipFile {
    eachEntry(): AsyncIterable<Entry>
    openReadStreamPromise(entry: Entry): Promise<Readable>
  }
}

const rules = z.array(z.string().max(512).refine(validPattern)).max(100)
const field = {
  key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/),
  label: z.string().trim().min(1).max(80)
}
const option = z.string().trim().min(1).max(100)
const setting = z.discriminatedUnion('type', [
  z.strictObject({ ...field, type: z.literal('checkbox'), default: z.boolean() }),
  z.strictObject({ ...field, type: z.literal('number'), default: z.number() }),
  z.strictObject({ ...field, type: z.literal('text'), default: z.string().max(2048) }),
  z.strictObject({ ...field, type: z.literal('select'), options: z.array(option).min(1).max(100), default: option })
]).refine(f => f.type !== 'select' || (f.options.includes(f.default) && new Set(f.options).size === f.options.length),
  '下拉选项不能重复，且必须包含默认值')

export function settingSchema(f: PluginSetting) {
  return f.type === 'select' ? z.enum(f.options) : f.type === 'text' ? z.string().max(2048) :
    f.type === 'checkbox' ? z.boolean() : z.number()
}

export function pluginValues(settings: PluginSetting[] = [], input?: unknown): PluginValues {
  if (input === undefined) return Object.fromEntries(settings.map(f => [f.key, f.default]))
  const shape = Object.fromEntries(settings.map(f => [f.key, settingSchema(f)]))
  return z.strictObject(shape).parse(input)
}

const manifest = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/),
  name: z.string().trim().min(1).max(80),
  icon: z.string().trim().max(65536).refine(value =>
    /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(value) ||
    (value.length <= 32 && !/[\p{Cc}\p{Z}]/u.test(value) &&
      Array.from(new Intl.Segmenter().segment(value)).length === 1), '图标需为单个字符或 PNG Data URL').default('🧩'),
  version: z.string().trim().min(1).max(32),
  description: z.string().max(500).optional(),
  settings: z.array(setting).min(1).max(50).refine(list => new Set(list.map(f => f.key)).size === list.length, '配置键重复').optional(),
  matches: rules.min(1),
  exclude: rules.optional()
})
const sources = z.strictObject({
  'plugin.json': z.string().min(1),
  'index.html': z.string().min(1).optional(),
  'content.js': z.string().min(1).optional(),
  'node.cjs': z.string().min(1).optional()
})
const limit = 1024 * 1024
export const archiveLimit = 2 * limit

export type InstalledPlugin = ExtensionItem & { files: PluginFiles }

const edits = z.partialRecord(sources.keyof(),
  z.union([z.string(), z.null(), z.array(z.strictObject({ from: z.string().min(1), to: z.string() })).min(1).max(100)]))

export function revisePlugin(previous: InstalledPlugin, source: string) {
  const changes = edits.parse(JSON.parse(source))
  const files: Record<string, string> = { ...previous.files }
  for (const [key, change] of Object.entries(changes)) {
    if (change === undefined) continue
    if (change === null) delete files[key]
    else if (typeof change === 'string') files[key] = change
    else for (const { from, to } of change) {
      const text = files[key]
      const at = text?.indexOf(from) ?? -1
      if (at < 0 || at !== text.lastIndexOf(from)) throw new Error(key + ' 需要唯一匹配的原文')
      files[key] = text.slice(0, at) + to + text.slice(at + from.length)
    }
  }
  const item = parsePlugin(files)
  if (item.id !== previous.id) throw new Error('不能修改插件 ID')
  if (JSON.stringify(item.files) === JSON.stringify(previous.files)) throw new Error('插件内容没有变化')
  item.pinned = previous.pinned
  for (const field of item.settings ?? []) {
    const value = settingSchema(field).safeParse(previous.values[field.key])
    if (value.success) item.values[field.key] = value.data
  }
  return item
}

export function parsePlugin(input: unknown): InstalledPlugin {
  const files = sources.parse(input)
  if (Object.values(files).reduce((n, s) => n + Buffer.byteLength(s), 0) > limit) throw new Error('插件超过 1 MB')
  const info = manifest.parse(JSON.parse(files['plugin.json']))
  if (!files['index.html'] && !files['content.js']) throw new Error('需要 index.html 或 content.js')
  if (files['content.js']) new Script(contentCode(files['content.js']))
  if (files['node.cjs']) {
    if (!files['index.html']) throw new Error('调用 Node.js 需要 index.html')
    new Script('(function(module, exports, require){\n' + files['node.cjs'] + '\n})')
  }
  return {
    ...info, values: pluginValues(info.settings), files, enabled: false, pinned: false,
    hasPopup: !!files['index.html'], hasContent: !!files['content.js'], hasNode: !!files['node.cjs']
  }
}

export function contentCode(code: string, values: PluginValues = {}) {
  return '((pluginSettings) => (async () => {\n' + code + '\n})())(' + JSON.stringify(values) + ')'
}

export async function unpack(data: Buffer) {
  if (data.length > archiveLimit) throw new Error('ZIP 超过 2 MB')
  const zip = await yauzl.fromBufferPromise(data, { strictFileNames: true })
  const files: Record<string, string> = Object.create(null)
  try {
    let remaining = limit
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName
      if (!Object.hasOwn(sources.shape, name) || name in files || entry.isEncrypted() ||
          ((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000) throw new Error('不支持的插件文件或重复文件：' + name)
      if (entry.uncompressedSize > remaining) throw new Error('解压后超过 1 MB')
      const chunks: Buffer[] = []
      for await (const chunk of await zip.openReadStreamPromise(entry)) {
        remaining -= chunk.length
        if (remaining < 0) throw new Error('解压后超过 1 MB')
        chunks.push(chunk)
      }
      const bytes = Buffer.concat(chunks)
      if (crc32(bytes) !== entry.crc32) throw new Error('ZIP 校验失败')
      files[name] = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    }
    return parsePlugin(files)
  } finally { zip.close() }
}

// ZIP STORE. Only four fixed ASCII filenames, no directories or ZIP64.
export function pack(files: PluginFiles) {
  const local: Buffer[] = []
  const directory: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const bytes = Buffer.from(text)
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(33, 12)
    header.writeUInt32LE(crc32(bytes), 14)
    header.writeUInt32LE(bytes.length, 18)
    header.writeUInt32LE(bytes.length, 22)
    header.writeUInt16LE(name.length, 26)
    local.push(header, Buffer.from(name), bytes)
    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50)
    record.writeUInt16LE(20, 4)
    header.copy(record, 6, 4)
    record.writeUInt32LE(offset, 42)
    directory.push(record, Buffer.from(name))
    offset += header.length + name.length + bytes.length
  }
  const central = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(directory.length / 2, 8)
  end.writeUInt16LE(directory.length / 2, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, central, end])
}
