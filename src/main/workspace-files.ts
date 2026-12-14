import { randomUUID } from 'node:crypto'
import {
  constants, linkSync, lstatSync, realpathSync, renameSync, unlinkSync, type Stats
} from 'node:fs'
import { access, lstat, open, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { dependencyDir } from './shell-guard'

const maxBytes = 512 * 1024
const noFollow = (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
const sensitiveName = /(?:^|[-_. ])(?:env|id_rsa|id_dsa|id_ecdsa|id_ed25519|authorized_keys|known_hosts|credentials?|secrets?|passwords?|passwd|shadow|tokens?|api[-_ ]?keys?|private[-_ ]?keys?|cookies?|login data|local state|wallet|keychain|kubeconfig|service[-_ ]?account)(?:$|[-_. ])/i
const sensitiveType = /\.(?:app|asar|pem|key|p8|p12|pfx|pkcs12|jks|kdbx?|keystore|keychain-db|crt|cer|der|gpg|ovpn|db|sqlite\d?|bak|swp)(?:\.|$)/i
const credential = /(?:^|[\r\n,{])[ \t]*(?:export[ \t]+)?["']?(?:[\w-]*[_-])?(?:api[_-]?key|password|(?:access|refresh|auth)?[_-]?token|secret(?:[_-]?key)?)["']?[ \t]*[:=][ \t]*\S/i
const reserved = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i
const unsafeChars = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u
const systemPath = /^\/(?:dev|proc|sys|etc|boot|s?bin|usr|root|system|applications|library|(?:private\/)?var(?!\/folders\/)|private\/etc|windows|program files(?: \(x86\))?|programdata)(?:\/|$)/i

function inside(root: string, file: string): boolean {
  const rel = relative(root, file)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)
}

function checkName(name: string, allowHiddenDependency = false) {
  const normalized = name.normalize('NFKC')
  if (!normalized || (normalized.startsWith('.') && !allowHiddenDependency) || /[\\/:\x00]|[. ]$/.test(normalized) ||
      unsafeChars.test(normalized) || reserved.test(normalized) ||
      sensitiveName.test(normalized) || sensitiveType.test(normalized)) {
    throw new Error('不允许访问隐藏、敏感或特殊路径')
  }
}

function localPath(value: string) {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096 ||
      unsafeChars.test(value) || /^[\\/]{2}/.test(value) ||
      (sep === '/' && value.includes('\\')) || value.split(/[\\/]/).includes('..') ||
      (sep === '\\' && /:/.test(value.replace(/^[a-z]:[\\/]/i, '')))) {
    throw new Error('路径无效或超出工作目录')
  }
  // macOS 的临时目录常以 /var 或 /tmp 开头；其他软链一律不接受。
  return process.platform === 'darwin' ? value.replace(/^\/(var|tmp)(?=\/|$)/, '/private/$1') : value
}

function sameNode(a: Stats, b: Stats) {
  return a.dev === b.dev && a.ino === b.ino
}

function unchanged(a: Stats, b: Stats) {
  return sameNode(a, b) && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs
}

function changed(): never {
  throw new Error('文件或目录在操作期间已更改，请重新读取后再试')
}

export function checkText(text: unknown): asserts text is string {
  if (typeof text !== 'string' || /[\x00-\x08\x0b\x0e-\x1f\ud800-\udfff]/u.test(text)) {
    throw new Error('仅支持 UTF-8 文本文件')
  }
  if (Buffer.byteLength(text) > maxBytes) throw new Error('文件超过 512 KiB 上限')
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text) || credential.test(text)) {
    throw new Error('不允许读写疑似包含凭据的文件')
  }
}

export async function readText(file: string, expected: Stats) {
  const handle = await open(file, constants.O_RDONLY | noFollow)
  try {
    if (!unchanged(expected, await handle.stat())) changed()
    const buffer = Buffer.alloc(expected.size)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
      if (!bytesRead) changed()
      offset += bytesRead
    }
    if (!unchanged(expected, await handle.stat())) changed()
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer)
    checkText(text)
    return text
  } finally {
    await handle.close()
  }
}

export class WorkspaceFiles {
  private readonly excluded: string[]
  /**
   * 位于应用数据目录内、但仍允许作为工作目录的子树。默认会话目录
   * （下载/日期/会话）就在这里面，所以必须在排除规则之前先认出来。
   */
  private readonly allowed: string[]

  constructor(protectedPaths: string[], allowedPaths: string[] = []) {
    this.excluded = protectedPaths.map(path => {
      try { return realpathSync.native(path) } catch { return localPath(resolve(path)) }
    })
    this.excluded.push(join(homedir(), 'Library'), join(homedir(), 'AppData'))
    this.allowed = allowedPaths.map(path => {
      try { return realpathSync.native(path) } catch { return localPath(resolve(path)) }
    })
  }

  private allow(file: string) {
    const key = file.normalize().toLowerCase()
    const allowed = this.allowed.find(dir => inside(dir.normalize().toLowerCase(), key))
    if (allowed) {
      // 只看这棵子树内部的段名，祖先里的 `.chengzi-browser` 不该让路径作废
      for (const part of relative(allowed, file).split(sep)) if (part) checkName(part)
      return
    }
    if (this.excluded.some(dir => inside(dir.normalize().toLowerCase(), key))) throw new Error('不允许访问应用目录')
    const parts = file.slice(parse(file).root.length).split(sep)
    if (systemPath.test('/' + parts.join('/'))) throw new Error('不允许访问系统目录')
    for (const part of parts) checkName(part)
  }

  async root(input: string | null) {
    if (!input) throw new Error('这个会话还没设置工作目录。请点输入框上方的工作目录按钮选一个文件夹。')
    const path = localPath(input)
    if (!isAbsolute(path)) throw new Error('工作目录必须是绝对路径')
    const root = resolve(path)
    if (root === parse(root).root || root === homedir() || root === '/private' || root === '/Users') {
      throw new Error('请选择具体的项目目录')
    }
    if (!(await this.inspect(root)).isDirectory()) throw new Error('请选择文件夹作为工作目录')
    return root
  }

  resolve(root: string, input: string) {
    const file = resolve(root, localPath(input))
    if (!inside(root, file)) throw new Error('路径不在工作目录内')
    this.allow(file)
    return file
  }

  /** 删除用的路径。依赖库目录名（含 .venv）可以出现，其他隐藏路径仍然拒绝。 */
  removalTarget(root: string, input: string) {
    const file = resolve(root, localPath(input))
    if (file === root || !inside(root, file)) throw new Error('不能删除工作目录本身或工作目录以外的路径')
    const key = file.normalize().toLowerCase()
    const allowed = this.allowed.find(dir => inside(dir.normalize().toLowerCase(), key))
    const check = (part: string) => { if (part) checkName(part, dependencyDir(part)) }
    if (allowed) {
      for (const part of relative(allowed, file).split(sep)) check(part)
      return file
    }
    if (this.excluded.some(dir => inside(dir.normalize().toLowerCase(), key))) throw new Error('不允许访问应用目录')
    const parts = file.slice(parse(file).root.length).split(sep)
    if (systemPath.test('/' + parts.join('/'))) throw new Error('不允许访问系统目录')
    for (const part of parts) check(part)
    return file
  }

  async inspect(file: string) {
    this.allow(file)
    const stat = await lstat(file)
    if (stat.isSymbolicLink() || await realpath(file) !== file) throw new Error('不允许访问软链路径')
    if (!stat.isDirectory()) {
      if (!stat.isFile() || stat.nlink !== 1 || stat.mode & 0o7000) throw new Error('不允许访问特殊文件或硬链接')
      if (stat.size > maxBytes) throw new Error('文件超过 512 KiB 上限')
    }
    return stat
  }

  async snapshot(file: string, action: 'read' | 'write' | 'edit') {
    const parent = await this.inspect(dirname(file))
    if (!parent.isDirectory()) throw new Error('父目录不存在')
    let stat: Stats
    try {
      stat = await this.inspect(file)
    } catch (error) {
      if (action === 'write' && (error as NodeJS.ErrnoException).code === 'ENOENT') return { file, parent, stat: null, text: '' }
      throw error
    }
    if (!stat.isFile()) throw new Error('请指定文件而非目录')
    if (action !== 'read') {
      if (!(stat.mode & 0o222)) throw new Error('不能覆盖只读文件')
      await access(file, constants.W_OK)
    }
    return { file, parent, stat, text: await readText(file, stat) }
  }

  async commit(snapshot: Awaited<ReturnType<WorkspaceFiles['snapshot']>>, text: string, signal: AbortSignal, checkPermissions: () => void) {
    const { file, parent, stat } = snapshot
    const dir = dirname(file)
    const temp = join(dir, `.chengzi-${randomUUID()}.tmp`)
    const checkParent = () => {
      if (!sameNode(parent, lstatSync(dir)) || realpathSync.native(dir) !== dir) changed()
    }
    signal.throwIfAborted()
    if (stat) {
      checkParent()
      if (!unchanged(stat, lstatSync(file)) || await readText(file, stat) !== snapshot.text) changed()
      signal.throwIfAborted()
    }
    checkParent()
    const handle = await open(temp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollow, 0o600)
    let staged: Stats | undefined
    try {
      staged = await handle.stat()
      checkParent()
      await handle.writeFile(text, { signal })
      if (stat) await handle.chmod(stat.mode & 0o777)
      await handle.sync()
      const ready = await handle.stat()
      await handle.close()
      // 最终比较与发布之间不让出主进程事件循环；并发写入的旧快照只能失败。
      signal.throwIfAborted()
      checkPermissions()
      checkParent()
      if (!sameNode(staged, ready) || ready.nlink !== 1 || !unchanged(ready, lstatSync(temp))) changed()
      if (stat) {
        if (!unchanged(stat, lstatSync(file))) changed()
        renameSync(temp, file)
        staged = undefined
      } else {
        // 新建不能使用会覆盖并发创建者的 rename。
        linkSync(temp, file)
      }
    } finally {
      if (staged) {
        try {
          checkParent()
          if (sameNode(staged, lstatSync(temp))) unlinkSync(temp)
        } catch { /* 目录已改变时不要跟随新路径清理 */ }
      }
      await handle.close()
    }
  }
}
