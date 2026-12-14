import { spawn } from 'node:child_process'
import { app, dialog, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync
} from 'node:fs'
import { lstat, mkdir, opendir, rm, unlink } from 'node:fs/promises'
import { basename, isAbsolute, join, matchesGlob, relative, sep } from 'node:path'
import { checkText, readText, WorkspaceFiles } from './workspace-files'
import type { Policy } from './permissions'
import { dependencyDir, dependencyHint, shellRemoves } from './shell-guard'

interface Context {
  policy?: Policy
  root: string | null
  sessionId: string
  signal: AbortSignal
  private: boolean
}

type Args = Record<string, unknown>
const outputBytes = 50 * 1024

function object(value: unknown): Args {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('工具参数必须是对象')
  return value as Args
}

function positive(value: unknown, fallback: number) {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error('行号和条数必须是正整数')
  return value
}

function readLines(text: string, args: Args) {
  const offset = positive(args.offset, 1)
  const limit = Math.min(positive(args.limit, 2000), 2000)
  const lines: { number: number; content: string }[] = []
  let bytes = 0
  let number = 0
  for (const content of splitLines(text)) {
    if (++number < offset) continue
    const line = { number, content }
    bytes += Buffer.byteLength(JSON.stringify(line)) + 1
    if (lines.length >= limit || bytes > outputBytes - 64) {
      if (!lines.length) throw new Error('单行超过 50 KiB，无法完整返回')
      return { data: { lines, next_offset: number } }
    }
    lines.push(line)
  }
  return { data: { lines, next_offset: null } }
}

function* splitLines(text: string) {
  for (const match of text.matchAll(/([^\r\n]*)(?:\r\n?|\n|$)/g)) {
    if (match[0]) yield match[1]
  }
}

function editedText(text: string, args: Args) {
  let edits = args.edits
  if (typeof edits === 'string') {
    try { edits = JSON.parse(edits) } catch { throw new Error('edits 不是有效的 JSON 数组') }
  }
  if (edits === undefined) edits = [args]
  if (!Array.isArray(edits) || !edits.length || edits.length > 64) throw new Error('请提供 1–64 段替换')
  for (const edit of edits) {
    const { oldText, newText } = object(edit)
    if (typeof oldText !== 'string' || !oldText || typeof newText !== 'string') {
      throw new Error('每段替换需要非空 oldText 和字符串 newText')
    }
    const start = text.indexOf(oldText)
    if (start < 0 || text.indexOf(oldText, start + 1) >= 0) throw new Error('oldText 必须在文件中恰好匹配一次')
    text = text.slice(0, start) + newText + text.slice(start + oldText.length)
    checkText(text)
  }
  return text
}

function globMatcher(pattern: unknown) {
  if (typeof pattern !== 'string' || !pattern || pattern.length > 160 ||
      /[{}()[\]!\\]/.test(pattern) || pattern.split('*').length > 9) {
    throw new Error('请使用简单文件名通配符，如 *.ts 或 **/*.md')
  }
  return (name: string) => matchesGlob(pattern.includes('/') ? name : basename(name), pattern)
}

function appendAudit(directory: string, record: object) {
  const time = new Date().toISOString()
  const audit = join(directory, `workspace-audit-${time.slice(0, 10)}.jsonl`)
  const flags = constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY |
    (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const fd = openSync(audit, flags, 0o600)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.nlink !== 1) throw new Error('审计路径异常')
      writeFileSync(fd, JSON.stringify({ time, ...record }) + '\n')
    } finally {
      closeSync(fd)
    }
  } catch { console.warn('无法保存工作目录操作摘要') }
}

export class Workspaces {
  private readonly files: WorkspaceFiles
  private readonly directory: string
  private readonly history: string

  constructor(directory: string) {
    this.directory = directory
    this.history = join(directory, 'workspace-recent.json')
    const appPath = app?.getAppPath?.()
    // 默认会话目录在下载目录下，属于应用数据目录的例外，必须显式放行
    this.files = new WorkspaceFiles(
      appPath ? [directory, appPath] : [directory],
      [join(directory, 'downloads')]
    )
  }

  /**
   * 默认工作目录：`downloads/yyyy-mm-dd/会话id`。
   *
   * 每个会话一个独立目录：下载、转码产物和写出的文件都落在同一处，
   * 相对路径因此永远指得到刚下载的文件；按日期分层便于事后清理。
   */
  async session(sessionId: string): Promise<string> {
    if (!/^[\w-]{8,64}$/.test(sessionId)) throw new Error('会话标识无效')
    const now = new Date()
    const two = (value: number) => String(value).padStart(2, '0')
    const dir = join(this.directory, 'downloads',
      `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`, sessionId)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    return dir
  }

  /**
   * 会话的默认工作目录。只读创建出来的路径，不落盘，
   * 供界面显示「未选择时文件会去哪」。
   */
  defaultPath(sessionId: string): string {
    const now = new Date()
    const two = (value: number) => String(value).padStart(2, '0')
    return join(this.directory, 'downloads',
      `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`, sessionId)
  }

  async choose(win: BrowserWindow, path?: string, ephemeral = false): Promise<string | null> {
    if (path === undefined) {
      const result = await dialog.showOpenDialog(win, {
        properties: ephemeral ? ['openDirectory', 'dontAddToRecent'] : ['openDirectory']
      })
      if (result.canceled || !result.filePaths.length) return null
      path = result.filePaths[0]
    }
    const root = await this.files.root(path)
    if (!ephemeral) {
      const recent = [root, ...this.recent().filter(item => item !== root)].slice(0, 5)
      mkdirSync(this.directory, { recursive: true, mode: 0o700 })
      const temp = `${this.history}.${randomUUID()}.tmp`
      writeFileSync(temp, JSON.stringify(recent), { flag: 'wx', mode: 0o600 })
      renameSync(temp, this.history)
    }
    return root
  }

  recent(): string[] {
    try {
      const stat = lstatSync(this.history)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 128 * 1024) return []
      const list = JSON.parse(readFileSync(this.history, 'utf8'))
      if (Array.isArray(list)) return list.filter(item => typeof item === 'string' && isAbsolute(item)).slice(0, 5)
    } catch { /* 首次运行或历史文件损坏 */ }
    return []
  }

  async execute(name: string, args: unknown, ctx: Context): Promise<unknown> {
    ctx.signal.throwIfAborted()
    const search = name === 'find' || name === 'grep'
    if (!search && name !== 'read' && name !== 'write' && name !== 'edit') throw new Error('不支持的文件工具')
    const root = await this.files.root(ctx.root)
    const params = object(args)
    if (params.path !== undefined && params.file_path !== undefined && params.path !== params.file_path) {
      throw new Error('path 与 file_path 不一致')
    }
    const input = params.path ?? params.file_path ?? (search ? '.' : undefined)
    if (typeof input !== 'string') throw new Error('请提供 path 或 file_path')
    const file = this.files.resolve(root, input)
    const policy = ctx.policy?.settings
    const checkPermissions = () => {
      ctx.signal.throwIfAborted()
      if (policy !== ctx.policy?.settings) {
        throw new Error('权限已变更，文件操作已取消，请重新发起')
      }
    }
    const readRule = ctx.policy?.fileRule(root, file, false)
    if (readRule === 'deny') throw new Error('文件访问被 Read 规则拒绝')
    if (search) {
      const results = await this.search(name, params, root, file, ctx)
      checkPermissions()
      return results
    }
    if (file === root) throw new Error('请指定工作目录内的文件')
    if (name === 'read') {
      checkPermissions()
      const { text } = await this.files.snapshot(file, 'read')
      checkPermissions()
      return readLines(text, params)
    }
    return this.write(name, params, root, file, ctx, checkPermissions)
  }

  async remove(input: string, ctx: Context) {
    ctx.signal.throwIfAborted()
    if (typeof input !== 'string' || !input.trim()) throw new Error('请提供 path')
    let noted = input
    let ok = false
    try {
      const root = await this.files.root(ctx.root)
      const file = this.files.removalTarget(root, input)
      noted = relative(root, file).split(sep).join('/')
      if (ctx.policy?.fileRule(root, file, true) === 'deny') throw new Error('文件访问被 Write 规则拒绝')
      const stat = await lstat(file).catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('文件不存在')
        throw new Error('无法读取要删除的路径')
      })
      if (stat.isSymbolicLink()) throw new Error('不允许删除软链')
      const again = await lstat(file)
      if (again.isSymbolicLink() || again.ino !== stat.ino || again.isDirectory() !== stat.isDirectory()) {
        throw new Error('路径在删除前已改变，请重新确认后再试')
      }
      let kind: 'file' | 'directory'
      if (stat.isDirectory()) {
        if (!dependencyDir(basename(file)) && !await pythonVenv(file)) {
          throw new Error(`不能删除整个文件夹。只有依赖库目录可以整棵删除：${dependencyHint}。其他目录请改为删除其中的文件。`)
        }
        kind = 'directory'
        await rm(file, Object.assign({ recursive: true, force: false }, { signal: ctx.signal }))
      } else if (stat.isFile()) {
        if (stat.nlink !== 1 || stat.mode & 0o7000) throw new Error('不允许删除特殊文件或硬链接')
        kind = 'file'
        await unlink(file)
      } else throw new Error('只能删除普通文件或依赖库目录')
      ok = true
      return { ok, path: noted, kind }
    } finally {
      if (!ctx.private) appendAudit(this.directory, { sessionId: ctx.sessionId, tool: 'rm', path: noted, ok })
    }
  }

  async shell(command: string, ctx: Context) {
    ctx.signal.throwIfAborted()
    if (typeof command !== 'string' || !command.trim()) throw new Error('请提供 command')
    const refusal = shellRemoves(command)
    if (refusal) throw new Error(refusal)
    let ok = false
    try {
      const root = await this.files.root(ctx.root)
      if (ctx.policy?.fileRule(root, root, true) === 'deny') throw new Error('文件访问被 Write 规则拒绝')
      const output = await runBash(command, root, ctx.signal)
      if (output.code !== 0) {
        const detail = (output.stderr || output.stdout || '命令失败').trim()
        throw new Error(`退出码 ${output.code}\n${detail}`.slice(0, 1200))
      }
      ok = true
      return { ok, stdout: output.stdout, stderr: output.stderr, ...(output.truncated && { truncated: true }) }
    } finally {
      if (!ctx.private) appendAudit(this.directory, { sessionId: ctx.sessionId, tool: 'bash', path: command.slice(0, 200), ok })
    }
  }

  private async write(name: 'write' | 'edit', args: Args, root: string, file: string, ctx: Context, checkPermissions: () => void) {
    const path = relative(root, file)
    let ok = false
    let bytes: number | undefined
    try {
      const rule = ctx.policy?.fileRule(root, file, true)
      if (rule === 'deny') throw new Error('文件访问被 Write 规则拒绝')
      const before = await this.files.snapshot(file, name)
      checkPermissions()
      const text = name === 'edit' ? editedText(before.text, args) : args.content
      checkText(text)
      bytes = Buffer.byteLength(text)
      checkPermissions()
      await this.files.commit(before, text, ctx.signal, checkPermissions)
      ok = true
      return { ok, path, bytes }
    } finally {
      if (!ctx.private) {
        appendAudit(this.directory, { sessionId: ctx.sessionId, tool: name, path, bytes, ok })
      }
    }
  }

  private async search(name: string, args: Args, root: string, start: string, ctx: Context) {
    const { signal } = ctx
    const pattern = args.pattern
    if (typeof pattern !== 'string' || !pattern || pattern.length > 512) throw new Error('请提供 1–512 个字符的 pattern')
    const matches = globMatcher(name === 'find' ? pattern : args.glob ?? '*')
    const limit = Math.min(positive(args.limit, 100), 100)
    const results: (string | { path: string; line: number; content: string })[] = []
    const queue = [start]
    let entries = 0
    let remaining = 16 * 1024 * 1024
    let output = 0
    while (queue.length) {
      signal.throwIfAborted()
      const file = queue.pop()!
      const rule = ctx.policy?.fileRule(root, file, false)
      if (rule === 'deny') {
        if (file === start) throw new Error('目录不允许批量检索，请使用 read 单独读取')
        continue
      }
      const stat = await this.files.inspect(file).catch(error => {
        if (file === start) throw error
        return null
      })
      if (!stat) continue
      if (stat.isDirectory()) {
        const dir = await opendir(file).catch(error => {
          if (file === start) throw error
          return null
        })
        if (!dir) continue
        for await (const entry of dir) {
          signal.throwIfAborted()
          if (++entries > 5000) throw new Error('搜索范围超过 5000 项，请缩小目录')
          if (entry.isDirectory() && entry.name === 'node_modules') continue
          if (!entry.isSymbolicLink() && !entry.name.startsWith('.')) queue.push(join(file, entry.name))
        }
        continue
      }
      const path = relative(root, file).split(sep).join('/')
      if (!matches(relative(start, file).split(sep).join('/') || basename(file))) continue
      if (name === 'find') {
        results.push(path)
      } else {
        remaining -= stat.size
        if (remaining < 0) throw new Error('搜索范围超过 16 MiB，请缩小目录或指定 glob')
        const text = await readText(file, stat).catch(error => {
          if (file === start) throw error
          return null
        })
        signal.throwIfAborted()
        if (!text) continue
        let line = 0
        for (const content of splitLines(text)) {
          line++
          if (!content.includes(pattern)) continue
          const hit = { path, line, content }
          output += Buffer.byteLength(JSON.stringify(hit)) + 1
          if (output > outputBytes) throw new Error('匹配内容超过 50 KiB，请缩小搜索范围')
          results.push(hit)
          if (results.length >= limit) return results
        }
      }
      if (results.length >= limit) break
    }
    return results
  }
}

async function pythonVenv(dir: string) {
  const file = async (path: string) => {
    try {
      const stat = await lstat(path)
      return stat.isFile() && !stat.isSymbolicLink()
    } catch { return false }
  }
  if (!await file(join(dir, 'pyvenv.cfg'))) return false
  return await file(join(dir, 'bin', 'python')) || await file(join(dir, 'bin', 'python3'))
    || await file(join(dir, 'Scripts', 'python.exe'))
}

function shellEnvironment() {
  const env: Record<string, string> = {}
  const keep = ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL', 'LC_CTYPE', 'USER', 'LOGNAME', 'SHELL', 'TERM', 'SYSTEMROOT', 'WINDIR']
  for (const key of keep) {
    const value = process.env[key]
    if (value && !/(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|PASSWD)/i.test(key)) env[key] = value
  }
  return env
}

function runBash(command: string, cwd: string, signal: AbortSignal) {
  const cap = 16_000
  return new Promise<{ code: number, stdout: string, stderr: string, truncated: boolean }>((resolve, reject) => {
    const child = spawn('bash', ['--noprofile', '--norc', '-c', command], {
      cwd, env: shellEnvironment(), detached: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
    })
    let stdout = ''
    let stderr = ''
    let truncated = false
    const take = (current: string, chunk: string) => {
      if (current.length >= cap) { truncated = true; return current }
      const next = current + chunk
      if (next.length > cap) { truncated = true; return next.slice(0, cap) }
      return next
    }
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => { stdout = take(stdout, chunk) })
    child.stderr.on('data', (chunk: string) => { stderr = take(stderr, chunk) })
    const kill = () => {
      if (!child.pid) return
      try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
    }
    signal.addEventListener('abort', kill, { once: true })
    child.on('error', error => {
      signal.removeEventListener('abort', kill)
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'
      reject(new Error(missing ? '未找到 bash' : `无法执行命令：${error.message}`))
    })
    child.on('close', code => {
      signal.removeEventListener('abort', kill)
      if (signal.aborted) reject(new DOMException('已停止', 'AbortError'))
      else resolve({ code: code ?? 1, stdout, stderr, truncated })
    })
  })
}
