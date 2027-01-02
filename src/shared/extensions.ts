export type PluginValues = Record<string, string | number | boolean>
export type PluginSetting = { key: string; label: string } & (
  | { type: 'text'; default: string }
  | { type: 'number'; default: number }
  | { type: 'checkbox'; default: boolean }
  | { type: 'select'; options: string[]; default: string }
)

export interface PluginManifest {
  id: string
  name: string
  icon?: string
  version: string
  description?: string
  matches: string[]
  settings?: PluginSetting[]
  exclude?: string[]
}

export interface PluginFiles {
  'plugin.json': string
  'index.html'?: string
  'content.js'?: string
  'node.cjs'?: string
}

export interface ExtensionItem extends PluginManifest {
  values: PluginValues
  icon: string
  hasPopup: boolean
  hasContent: boolean
  hasNode: boolean
  enabled: boolean
  pinned: boolean
  error?: string
}

export type ExtensionChange =
  | { type: 'import' }
  | { type: 'configure'; id: string; values: PluginValues }
  | { type: 'toggle' | 'export' | 'remove' | 'pin' | 'run'; id: string }

const pattern = /^(https?|\*):\/\/(\*|(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*)(\/[^\s#]*)$/i

export function validPattern(rule: string) {
  return pattern.test(rule)
}

function match(rule: string, url: URL) {
  const parts = pattern.exec(rule)
  if (!parts) return false
  const [, scheme, domain, path] = parts
  if (scheme !== '*' && scheme.toLowerCase() + ':' !== url.protocol) return false
  const host = domain.toLowerCase()
  if (host.startsWith('*.')) {
    if (url.hostname !== host.slice(2) && !url.hostname.endsWith(host.slice(1))) return false
  } else if (host !== '*' && url.hostname !== host) return false

  const target = url.pathname + url.search
  const pieces = path.split('*')
  if (pieces.length === 1) return target === path
  const last = pieces.pop()!
  if (!target.startsWith(pieces[0]) || !target.endsWith(last)) return false
  let offset = pieces[0].length
  for (const piece of pieces.slice(1)) {
    const index = target.indexOf(piece, offset)
    if (index < 0) return false
    offset = index + piece.length
  }
  return offset <= target.length - last.length
}

export function matchesPlugin(plugin: PluginManifest, address: string) {
  const url = URL.parse(address)
  return !!url && ['http:', 'https:'].includes(url.protocol) &&
    plugin.matches.some(rule => match(rule, url)) && !plugin.exclude?.some(rule => match(rule, url))
}
