/** 允许整棵删除的依赖库目录名。大小写不敏感，必须命中目录本身的名字。 */
export const dependencyDirs = [
  'node_modules', 'bower_components', 'jspm_packages', 'web_modules', 'vendor',
  'venv', '.venv', 'virtualenv', '.virtualenv', '.tox', '.nox', '__pypackages__',
  'site-packages', 'pods', 'carthage', 'elm-stuff'
] as const

const dependencySet = new Set<string>(dependencyDirs)
const removers = new Set(['rm', 'rmdir', 'unlink'])
const windowsRemovers = new Set(['del', 'erase', 'rd', 'remove-item', 'ri'])
const windowsShells = new Set(['cmd', 'powershell', 'pwsh'])
const shells = new Set(['bash', 'sh', 'zsh', 'dash', 'eval', 'exec', ...windowsShells])

export function dependencyDir(name: string) {
  return dependencySet.has(name.normalize('NFKC').toLowerCase())
}

export const dependencyHint = 'node_modules、bower_components、jspm_packages、web_modules、vendor、venv、.venv、virtualenv、.virtualenv、.tox、.nox、__pypackages__、site-packages、Pods、Carthage、elm-stuff，或目录内同时有 pyvenv.cfg 和解释器的 Python 虚拟环境'

const removalRefusal = `删除请用 rm 工具，不要在 bash 里执行。rm 可以删除文件；整个文件夹只有依赖库目录能删（${dependencyHint}）。`

/** bash 命令里只要会出现删除，就拒绝，让模型改走 rm 工具。 */
export function shellRemoves(command: string, windows = process.platform === 'win32'): string | null {
  return scan(command, 0, windows) ? removalRefusal : null
}

function baseName(word: string) {
  const cut = Math.max(word.lastIndexOf('/'), word.lastIndexOf('\\'))
  return (cut >= 0 ? word.slice(cut + 1) : word).toLowerCase().replace(/\.exe$/, '')
}

/** 与删除检查共用分词和嵌套命令解析。可执行文件本身允许位于 /bin 等系统目录。 */
export function checkShell(command: string, checkPath: (word: string) => void) {
  if (scan(command, 0, process.platform === 'win32', checkPath)) throw new Error(removalRefusal)
}

function scan(command: string, depth: number, windows: boolean, checkPath?: (word: string) => void): boolean {
  if (depth > 4) return true
  for (const words of commandWords(command, windows)) {
    if (words.some(word => removers.has(baseName(word)) || (windows && windowsRemovers.has(baseName(word))))) return true
    let index = 0
    while (index < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[index])) index++
    const bin = baseName(words[index] ?? '')
    const rest = words.slice(index + 1)
    if (bin === 'find' && rest.includes('-delete')) return true
    if (bin === 'git' && rest.includes('clean')) return true
    if (checkPath) {
      if (['sudo', 'su', 'doas', 'pkexec', 'runas'].includes(bin)) throw new Error('不允许执行提权命令')
      for (const [i, word] of words.entries()) {
        if (i !== index || word.includes('>')) checkPath(word)
      }
    }
    if (shells.has(bin)) {
      for (const arg of rest) {
        if (!arg.startsWith('-') && scan(arg, depth + 1, windowsShells.has(bin), checkPath)) return true
      }
    }
  }
  return false
}

function commandWords(source: string, windows: boolean) {
  const commands: string[][] = []
  const walk = (text: string) => {
    let words: string[] = []
    let current = ''
    let quote: "'" | '"' | '' = ''
    const pushWord = () => {
      if (!current) return
      words.push(current)
      current = ''
    }
    const pushCommand = () => {
      pushWord()
      if (words.length) commands.push(words)
      words = []
    }
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      if (quote === "'") {
        if (ch === "'") quote = ''
        else current += ch
        continue
      }
      if (windows && ch === '^' && !quote && text[i + 1]) { current += text[++i]; continue }
      if (!windows && ch === '\\') {
        if (text[i + 1] === '\n') { i++; continue }
        if (text[i + 1]) current += text[++i]
        continue
      }
      if (quote === '"') {
        if (ch === '"') quote = ''
        else if (ch === '$' && text[i + 1] === '(') {
          const end = closeParen(text, i + 1)
          walk(text.slice(i + 2, end))
          i = end
        } else current += ch
        continue
      }
      if (!windows && ch === "'") { quote = "'"; continue }
      if (ch === '"') { quote = '"'; continue }
      if (ch === '`') {
        const end = text.indexOf('`', i + 1)
        walk(text.slice(i + 1, end < 0 ? text.length : end))
        if (end < 0) break
        i = end
        continue
      }
      if (ch === '$' && text[i + 1] === '(') {
        const end = closeParen(text, i + 1)
        walk(text.slice(i + 2, end))
        i = end
        continue
      }
      if (windows && (ch === '(' || ch === ')')) { pushCommand(); continue }
      if (windows && ch === '@' && !current) continue
      if (!windows && ch === '#' && !current) {
        const newline = text.indexOf('\n', i)
        if (newline < 0) break
        i = newline
        continue
      }
      if (ch === ' ' || ch === '\t') { pushWord(); continue }
      if (ch === '\n' || ch === ';' || ch === '|' || ch === '&') {
        pushCommand()
        if ((ch === '|' || ch === '&') && text[i + 1] === ch) i++
        continue
      }
      current += ch
    }
    pushCommand()
  }
  walk(source)
  return commands
}

function closeParen(text: string, open: number) {
  let depth = 1
  let quote = ''
  for (let i = open + 1; i < text.length; i++) {
    const ch = text[i]
    if (quote === "'") {
      if (ch === "'") quote = ''
      continue
    }
    if (ch === '\\') { i++; continue }
    if (quote === '"') {
      if (ch === '"') quote = ''
      continue
    }
    if (ch === "'") { quote = "'"; continue }
    if (ch === '"') { quote = '"'; continue }
    if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (!depth) return i
    }
  }
  return text.length
}
