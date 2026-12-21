import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

// Never give the shell a path or URL controlled by an extension.
export async function readIcon(root: string, icons: unknown) {
  const file = icons && typeof icons === 'object' ? Object.entries(icons)
    .sort(([a], [b]) => Math.abs(+a - 48) - Math.abs(+b - 48))[0]?.[1] : icons
  if (typeof file !== 'string' || /\\|:|(^|\/)\.\.(\/|$)/.test(file) || !/\.png$/i.test(file)) return
  const path = join(root, file)
  const info = await stat(path)
  if (!info.isFile() || info.size > 256 * 1024) return
  const data = await readFile(path)
  if (data.length < 24 || data.readUInt32BE(0) !== 0x89504e47 || data.readUInt32BE(16) > 1024 || data.readUInt32BE(20) > 1024) return
  return 'data:image/png;base64,' + data.toString('base64')
}
