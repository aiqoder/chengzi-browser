import type { Extension, Input } from 'electron'

const platform = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'linux'
interface Command {
  description?: string
  suggested_key?: Record<string, string>
}

export function commands(ext: Extension) {
  return Object.entries((ext.manifest.commands ?? {}) as Record<string, Command>).map(([name, command]) => ({
    name, description: command.description ?? '',
    shortcut: command.suggested_key?.[platform] ?? command.suggested_key?.default ?? ''
  }))
}

// Browser shortcuts always take priority. Never register global shortcuts or plain keys.
export function shortcutMatches(input: Input, shortcut: string) {
  if (!(input.control || input.alt || input.meta) || !shortcut) return false
  const keys = shortcut.split('+')
  const key = keys.pop()
  const mac = platform === 'mac'
  if (input.control !== (keys.includes('MacCtrl') || (!mac && keys.includes('Ctrl'))) ||
      input.meta !== (mac && (keys.includes('Ctrl') || keys.includes('Command'))) ||
      input.alt !== (keys.includes('Alt') || keys.includes('Option')) ||
      input.shift !== keys.includes('Shift')) return false
  const code = input.code.replace(/^(?:Key|Digit|Arrow)/, '')
  return code === key
}
