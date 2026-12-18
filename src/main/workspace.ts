import { BackgroundTasks, runShell } from './shell'
import { app, dialog, shell, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync
} from 'node:fs'
import { lstat, opendir, rm, unlink } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { basename, dirname, isAbsolute, join, matchesGlob, relative, sep } from 'node:path'
import { checkText, displayPath, localPath, readText, WorkspaceFiles } from './workspace-files'
import type { Policy } from './permissions'
import { checkShell, dependencyDir, dependencyHint } from './shell-guard'
import { checkCommandPath } from './system-paths'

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
  readonly background = new BackgroundTasks()
  readonly mediaFiles: WorkspaceFiles
  private readonly files: WorkspaceFiles
  private readonly directory: string
  private readonly history: string

  private trash = true
  get useTrash() { return this.trash }

  setUseTrash(enabled: boolean) {
    if (typeof enabled !== 'boolean') throw new Error('删除选项无效')
    const temp = join(this.directory, `deletion.json.${randomUUID()}.tmp`)
    writeFileSync(temp, JSON.stringify({ useTrash: enabled }), { flag: 'wx', mode: 0o600 })
    renameSync(temp, join(this.directory, 'deletion.json'))
    this.trash = enabled
    return enabled
  }

  constructor(directory: string) {
    try {
      this.trash = JSON.parse(readFileSync(join(directory, 'deletion.json'), 'utf8')).useTrash !== false
    } catch { /* 缺失或损坏时保留可恢复删除 */ }
    this.directory = directory
    this.history = join(directory, 'workspace-recent.json')
    const appPath = app?.getAppPath?.()
    // 默认会话目录在下载目录下，属于应用数据目录的例外，必须显式放行
    const excluded = appPath ? [directory, appPath] : [directory]
    this.files = new WorkspaceFiles(excluded, [join(directory, 'downloads')])
    this.mediaFiles = new WorkspaceFiles(excluded,
      ['downloads', 'screenshots', 'screencasts', 'media'].map(name => join(directory, name)))
  }

  /**
   * 默认工作目录：`downloads/yyyy-mm-dd/会话id`。
   *
   * 每个会话一个独立目录：下载、转码产物和写出的文件都落在同一处，
   * 相对路径因此永远指得到刚下载的文件；按日期分层便于事后清理。
   */
  async session(sessionId: string): Promise<string> {
    if (!/^[\w-]{8,64}$/.test(sessionId)) throw new Error('会话标识无效')
    return this.files.ensureDirectory(this.defaultPath(sessionId))
  }

  async revealFile(input: string, workspace: string | undefined, policy: Policy) {
    try {
      if (typeof input !== 'string' || input.length > 4096) return false
      const path = localPath(/^file:\/\/\//i.test(input) ? fileURLToPath(input) : input)
      // 旧会话没有保存本轮工作目录，不能用当前目录猜测相对路径。
      const root = workspace ? localPath(workspace) : dirname(path)
      if (!isAbsolute(root)) return false
      const file = this.mediaFiles.resolve(root, path)
      if (policy.fileRule(root, file, false) === 'deny') return false
      await this.mediaFiles.inspect(file, 'media')
      shell.showItemInFolder(file)
      return true
    } catch { return false }
  }

  /** 在系统文件管理器中打开工作目录。未指定目录时打开该会话的默认目录。 */
  async openFolder(path: string | null | undefined, sessionId?: string): Promise<boolean> {
    try {
      const dir = path
        ? await this.validate(path)
        : sessionId ? await this.session(sessionId) : null
      if (!dir) return false
      return !(await shell.openPath(dir))
    } catch { return false }
  }

  async validate(path: string) {
    return this.files.root(path)
  }

  /**
   * 会话的默认工作目录。只读创建出来的路径，不落盘，
   * 供界面显示「未选择时文件会去哪」。
   */
  defaultPath(sessionId: string): string {
    const now = new Date()
    const two = (value: number) => String(value).padStart(2, '0')
    return localPath(join(this.directory, 'downloads',
      `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`, sessionId))
  }

  async choose(win: BrowserWindow, path?: string | null, ephemeral = false): Promise<string | null> {
    if (path === undefined) {
      const result = await dialog.showOpenDialog(win, {
        properties: ephemeral ? ['openDirectory', 'dontAddToRecent'] : ['openDirectory']
      })
      if (result.canceled || !result.filePaths.length) return null
      path = result.filePaths[0]
    }
    const root = path === null ? null : await this.validate(path)
    if (!ephemeral) {
      const { paths } = this.historyState()
      const recent = root ? [root, ...paths.filter(item => item !== root)].slice(0, 5) : paths
      mkdirSync(this.directory, { recursive: true, mode: 0o700 })
      const temp = `${this.history}.${randomUUID()}.tmp`
      writeFileSync(temp, JSON.stringify({ paths: recent, selected: root }), { flag: 'wx', mode: 0o600 })
      renameSync(temp, this.history)
    }
    return root
  }

  private historyState(): { paths: string[]; selected?: string | null } {
    try {
      const stat = lstatSync(this.history)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 128 * 1024) return { paths: [] }
      const data = JSON.parse(readFileSync(this.history, 'utf8'))
      // 旧版本只保存最近目录数组，第一项就是上次选择。
      const list = Array.isArray(data) ? data : data.paths
      if (!Array.isArray(list)) return { paths: [] }
      const paths = list.filter((item): item is string => typeof item === 'string' && isAbsolute(item)).slice(0, 5)
      const selected = Array.isArray(data) ? paths[0] : data.selected
      return { paths, selected: paths.includes(selected) ? selected : null }
    } catch { return { paths: [] } }
  }

  async recent() {
    const { paths, selected } = this.historyState()
    return { paths, selected: selected ? await this.validate(selected).catch(() => null) : selected }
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
    if (file === root) throw new Error('请指定文件路径')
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
      noted = displayPath(root, file)
      if (ctx.policy?.fileRule(root, file, true) === 'deny') throw new Error('文件访问被 Write 规则拒绝')
      const stat = await this.files.inspect(file, 'remove').catch(error => {
        if (!(error as NodeJS.ErrnoException).code) throw error
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('文件不存在')
        throw new Error('无法读取要删除的路径')
      })
      const checkTarget = async () => {
        const again = await this.files.inspect(file, 'remove')
        if (again.dev !== stat.dev || again.ino !== stat.ino || again.isDirectory() !== stat.isDirectory()) {
          throw new Error('路径在删除前已改变，请重新确认后再试')
        }
        ctx.signal.throwIfAborted()
      }
      let kind: 'file' | 'directory'
      if (stat.isDirectory()) {
        if (!dependencyDir(basename(file)) && !await pythonVenv(file)) {
          throw new Error(`不能删除整个文件夹。只有依赖库目录可以整棵删除：${dependencyHint}。其他目录请改为删除其中的文件。`)
        }
        kind = 'directory'
      } else if (stat.isFile()) kind = 'file'
      else throw new Error('只能删除普通文件或依赖库目录')
      await checkTarget()
      const trashed = this.trash
      if (trashed) {
        await shell.trashItem(file).catch(() => { throw new Error('无法移动到废纸篓或回收站，已取消删除') })
      } else if (kind === 'directory') {
        await rm(file, Object.assign({ recursive: true, force: false }, { signal: ctx.signal }))
      } else await unlink(file)
      ok = true
      return { ok, path: noted, kind, ...(trashed && { trashed }) }
    } finally {
      if (!ctx.private) appendAudit(this.directory, { sessionId: ctx.sessionId, tool: 'rm', path: noted, ok })
    }
  }

  async shell(command: string, ctx: Context, background = false) {
    ctx.signal.throwIfAborted()
    if (typeof command !== 'string' || !command.trim()) throw new Error('请提供 command')
    let ok = false
    try {
      const root = await this.files.root(ctx.root)
      if (ctx.policy?.fileRule(root, root, true) === 'deny') throw new Error('文件访问被 Write 规则拒绝')
      checkShell(command, word => checkCommandPath(word, root))
      if (background) {
        const task = await this.background.start({ sessionId: ctx.sessionId }, command, root, ctx.signal)
        ok = true
        return task
      }
      const output = await runShell(command, root, ctx.signal)
      if (output.code !== 0) {
        const detail = (output.stderr || output.stdout || '命令失败').trim()
        throw new Error(`退出码 ${output.code}\n${detail}`.slice(0, 1200))
      }
      ok = true
      return { ok, stdout: output.stdout, stderr: output.stderr, ...(output.truncated && { truncated: true }) }
    } finally {
      if (!ctx.private) appendAudit(this.directory, { sessionId: ctx.sessionId, tool: background ? 'background' : 'bash', path: command.slice(0, 200), ok })
    }
  }

  private async write(name: 'write' | 'edit', args: Args, root: string, file: string, ctx: Context, checkPermissions: () => void) {
    const path = displayPath(root, file)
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
      const path = displayPath(root, file)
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
