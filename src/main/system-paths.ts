import { spawn, type SpawnOptionsWithStdioTuple } from 'node:child_process'
import { dirname, isAbsolute, parse, resolve, sep } from 'node:path'
import { existsSync, realpathSync } from 'node:fs'

const systemDirs = [
  'bin', 'sbin', 'boot', 'efi', 'dev', 'etc', 'lib', 'lib32', 'lib64', 'libx32', 'opt', 'proc',
  'root', 'run', 'snap', 'sys', 'usr', 'System', 'Library', 'Applications', 'cores',
  'Windows', 'WinNT', 'Program Files', 'Program Files (x86)', 'ProgramData', 'System Volume Information',
  'Recovery', 'Documents and Settings', 'PerfLogs'
]
const names = new Set(systemDirs.map(name => name.toLowerCase()))
const windowsDirs = process.platform === 'win32'
  ? ['SystemRoot', 'windir', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData'].flatMap(name => {
      const dir = process.env[name]
      return dir && isAbsolute(dir) ? [resolve(dir).toLowerCase()] : []
    })
  : []

/** 输入为已解析的绝对路径。按路径段判断，不误伤 usr-backup 等同前缀目录。 */
export function protectedPath(file: string) {
  const path = file.slice(parse(file).root.length).split(sep).join('/').toLowerCase()
  const first = path.split('/', 1)[0]
  if (!first || names.has(first) || /^progra~\d+$/.test(first)) return true
  if (/^(?:home|users|volumes)$|^users\/[^/]+\/(?:appdata|library)(?:\/|$)/.test(path)) return true
  if (first === 'private' || first === 'var') {
    // macOS 的临时目录通过 /tmp、/var 别名和 /private 下的真实路径访问。
    return process.platform !== 'darwin' || !/^(?:private\/tmp(?:\/|$)|(?:private\/)?var\/folders\/)/.test(path)
  }
  const key = file.toLowerCase()
  return windowsDirs.some(dir => key === dir || key.startsWith(dir + sep))
}

/** 检查命令参数中的显式路径，包括重定向、变量赋值和脚本里的字符串字面量。 */
export function checkCommandPath(word: string, cwd: string) {
  for (const part of word.split(/['"`<>=,]/)) {
    if (!part || part === '/dev/null') continue
    if (process.platform === 'win32' && /%(?:systemroot|windir|programfiles(?:\(x86\))?|programdata)%/i.test(part)) {
      throw new Error('命令不能访问系统目录')
    }
    const file = resolve(cwd, part)
    if (!part.includes(sep) && !part.includes('/') && !existsSync(file)) continue
    if (protectedPath(file)) throw new Error('命令不能访问系统目录')
    // 新建文件时目标尚不存在，检查最近的实际父目录。
    let parent = file
    while (true) {
      let actual: string
      try { actual = realpathSync.native(parent) } catch {
        if (dirname(parent) === parent) break
        parent = dirname(parent)
        continue
      }
      if (actual !== parent && protectedPath(actual)) throw new Error('命令不能通过软链访问系统目录')
      break
    }
  }
}

// macOS 桌面应用额外在内核层限制命令、媒体进程和它们的子进程写系统目录。
// 仍允许执行 /usr/bin 中的程序，使用 /dev/null 及系统临时目录。
const macProfile = `(version 1)
(allow default)
(deny file-write*
  ${systemDirs.filter(dir => dir !== 'dev').map(dir => `(subpath "/${dir}")`).join('\n  ')}
  (require-all (subpath "/dev")
    (require-not (literal "/dev/null"))
    (require-not (literal "/dev/tty")))
  (require-all (subpath "/private")
    (require-not (subpath "/private/tmp"))
    (require-not (subpath "/private/var/folders"))))`

export function guardedSpawn(command: string, args: string[], options: SpawnOptionsWithStdioTuple<'ignore', 'pipe', 'pipe'>) {
  if (process.platform === 'darwin' && process.versions.electron) {
    return spawn('/usr/bin/sandbox-exec', ['-p', macProfile, command, ...args], options)
  }
  return spawn(command, args, options)
}
