import { checkCommandPath, guardedSpawn } from './system-paths'
import { constants } from 'node:fs'
import { access, lstat, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, parse, resolve } from 'node:path'
import { localPath, WorkspaceFiles } from './workspace-files'
import type { Policy } from './permissions'
import {
  buildArgs, extension, mediaContainers, mediaOutputs, parseProbe, playlists,
  type MediaCommand, type MediaSpec
} from './ffmpeg-args'

/**
 * 内置 ffmpeg 的查找顺序：
 * 1. `CHENGZI_FFMPEG` / `CHENGZI_FFPROBE`（开发调试指定版本）
 * 2. 安装包 `resources/media/<平台>-<架构>/`
 * 3. 仓库 `resources/media/<平台>-<架构>/`（npm run dev）
 *
 * 只接受我们自己放进去的二进制，不接受用户或模型提供的路径。
 */
function candidates(name: 'ffmpeg' | 'ffprobe') {
  const suffix = process.platform === 'win32' ? '.exe' : ''
  const file = name + suffix
  const roots = [
    process.resourcesPath ? join(process.resourcesPath, 'media') : '',
    join(__dirname, '../../resources/media'),
    join(process.cwd(), 'resources/media')
  ].filter(Boolean)
  return roots.map(root => join(root, `${process.platform}-${process.arch}`, file))
}

const located = new Map<string, string | null>()

async function executable(file: string) {
  try {
    const info = await lstat(file)
    if (!info.isFile() || info.isSymbolicLink()) return false
    await access(file, constants.X_OK)
    return true
  } catch { return false }
}

export async function locate(name: 'ffmpeg' | 'ffprobe') {
  if (located.has(name)) return located.get(name)!
  let path: string | null = null
  const custom = process.env[name === 'ffmpeg' ? 'CHENGZI_FFMPEG' : 'CHENGZI_FFPROBE']
  if (custom && isAbsolute(custom) && await executable(custom)) path = custom
  if (!path) {
    for (const file of candidates(name)) {
      if (await executable(file)) { path = file; break }
    }
  }
  located.set(name, path)
  return path
}

/** 仅用于测试：重新查找二进制。 */
export function resetMediaBinaries() {
  located.clear()
}

/** 子进程环境只保留必要变量，避免代理等配置让 ffmpeg 走网络。 */
export function environment() {
  const keep = ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL', 'SYSTEMROOT', 'WINDIR']
  const env: Record<string, string> = { AV_LOG_FORCE_NOCOLOR: '1' }
  for (const key of keep) {
    const value = process.env[key]
    if (value) env[key] = value
  }
  return env
}

interface Result { code: number; stderr: string; stdout: string }

function execute(binary: string, args: string[], signal: AbortSignal, timeoutMs: number,
  onProgress?: (seconds: number) => void): Promise<Result> {
  return new Promise((done, reject) => {
    const child = guardedSpawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'], env: environment(), windowsHide: true })
    let stderr = ''
    let stdout = ''
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, timeoutMs)
    const stop = () => child.kill('SIGKILL')
    signal.addEventListener('abort', stop, { once: true })
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
    }
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      if (onProgress) {
        for (const line of chunk.split('\n')) {
          const match = /^out_time_ms=(\d+)/.exec(line.trim())
          if (match) onProgress(Number(match[1]) / 1e6)
        }
      }
      if (stdout.length < 64 * 1024) stdout += chunk
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      if (stderr.length < 16_000) stderr += chunk
    })
    child.on('error', error => {
      finish()
      reject(new Error(`无法启动 ffmpeg：${error.message}`))
    })
    child.on('close', code => {
      finish()
      if (signal.aborted) reject(new DOMException('已停止', 'AbortError'))
      else if (timedOut) reject(new Error(`ffmpeg 执行超时（${Math.round(timeoutMs / 1000)} 秒）`))
      else done({ code: code ?? 1, stderr, stdout })
    })
  })
}

/** 从 stderr 里挑一句人能看懂的错因，不回传完整日志。 */
function explain(stderr: string) {
  const lines = stderr.split('\n').map(line => line.trim()).filter(Boolean)
  const known = lines.find(line => /No such file|Invalid data|does not contain|Unknown encoder|Permission denied|No space left|Output file #0 does not contain/i.test(line))
  return (known ?? lines.at(-1) ?? '').replace(/^\[[^\]]*\]\s*/, '').slice(0, 400) || 'ffmpeg 执行失败'
}

export interface MediaContext {
  /** 会话工作目录，没有时默认使用媒体目录 */
  root: string | null
  signal: AbortSignal
}

export class Media {
  constructor(
    private readonly directory: string,
    private readonly files = new WorkspaceFiles([]),
    private readonly policy?: Policy
  ) {}

  private path(root: string | null, raw: string, write: boolean) {
    const base = localPath(root ?? join(this.directory, 'media'))
    const file = this.files.resolve(base, raw)
    if (this.policy?.fileRule(base, file, write) === 'deny') throw new Error('访问策略禁止使用此媒体路径')
    return file
  }

  /**
   * 相对路径的候选根，按优先级：会话工作目录 → 下载 → 媒体 → 截图 → 录屏。
   *
   * 以前输入固定落在 downloads、输出固定落在 media，刚生成的成品用相对路径
   * 立刻 probe 就会「找不到输入文件」。现在两处共用同一组候选根，先看文件
   * 实际在哪，再决定用哪个根。
   */
  private bases(root: string | null) {
    return [...new Set([root, join(this.directory, 'downloads'), join(this.directory, 'media'),
      join(this.directory, 'screenshots'), join(this.directory, 'screencasts')].filter(Boolean) as string[])]
  }

  private async input(root: string | null, value: unknown, label = '输入文件', directory = false) {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`${label}需要一个路径`)
    const raw = value.trim()
    // 网址/流地址要明确说清楚：这里只处理本地文件
    if (/^[a-z][\w+.-]*:\/\//i.test(raw) && !/^file:/i.test(raw)) {
      throw new Error(`${label}必须是本地文件，不能是网址；请先把媒体下载到本地`)
    }
    const path = localPath(raw)
    // 播放列表会访问网络，先挡掉；除此之外不按扩展名限制输入——
    // ffmpeg 按内容嗅探容器，`.m4s` 这类 DASH 分片其实是标准 mp4 片段。
    const declared = extension(raw)
    if (playlists.has(declared)) throw new Error(`${declared} 播放列表会访问网络，请先把视频下载到本地`)
    let file: string | undefined
    if (isAbsolute(path)) {
      file = path
    } else {
      for (const base of this.bases(root)) {
        const candidate = this.files.resolve(base, path)
        if (await lstat(candidate).then(() => true, () => false)) { file = candidate; break }
      }
      file ??= resolve(this.bases(root)[0], raw)
    }
    const real = this.path(root, file, false)
    const info = await this.files.inspect(real, 'media').catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`找不到${label}：${raw}`)
      throw error
    })
    if (directory) {
      if (!info.isDirectory()) throw new Error(`${label}必须是目录`)
      return real
    }
    if (!info.isFile()) throw new Error(`${label}必须是普通文件`)
    if (info.size === 0) throw new Error(`${label}是空文件`)
    if (info.size > 4 * 1024 ** 3) throw new Error('单个媒体文件不能超过 4 GiB')
    const ext = extension(real)
    if (playlists.has(ext)) throw new Error(`${ext} 播放列表会访问网络，请先把视频下载到本地`)
    return real
  }

  /**
   * 输出遵循文件工具的路径保护，不覆盖输入，不写软链或目录。
   *
   * `any` 用于 `run`：允许写任何媒体容器扩展名（含 `.m4s` 这类中间分片），
   * 但仍然拒绝可执行/脚本后缀，避免把 ffmpeg 变成写任意文件的工具。
   */
  private async output(root: string | null, value: unknown, input?: string, any = false) {
    if (typeof value !== 'string' || !value.trim()) throw new Error('输出文件需要一个路径')
    const file = this.path(root, value.trim(), true)
    const ext = extension(file)
    if (any ? !mediaContainers.has(ext) : !mediaOutputs.has(ext)) {
      throw new Error(`不支持的输出格式 ${ext || '（无扩展名）'}，可用 mp4、webm、mov、mp3、m4a、wav、flac、gif、png、jpg、webp`)
    }
    if (input && file === input) throw new Error('输出文件不能与输入文件相同')
    await this.files.ensureDirectory(dirname(file))
    const info = await this.files.inspect(file, 'media').catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return null
    })
    if (info && !info.isFile()) throw new Error('输出路径已被目录占用')
    return file
  }

  private async ensureDirectory(root: string | null, value: unknown, label: string) {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`${label}需要一个目录路径`)
    return this.files.ensureDirectory(this.path(root, value.trim(), true))
  }

  async binary(name: 'ffmpeg' | 'ffprobe') {
    const path = await locate(name)
    if (!path) {
      throw new Error(`未找到内置的 ${name}。请运行 npm run media:fetch 下载二进制，或用 CHENGZI_${name.toUpperCase()} 指定`)
    }
    return path
  }

  async available() {
    return { ffmpeg: !!await locate('ffmpeg'), ffprobe: !!await locate('ffprobe') }
  }

  async probe(root: string | null, value: unknown, signal: AbortSignal) {
    const file = await this.input(root, value)
    const binary = await this.binary('ffprobe')
    const result = await execute(binary,
      ['-hide_banner', '-loglevel', 'error', '-print_format', 'json', '-show_format', '-show_streams',
        '-protocol_whitelist', 'file', file], signal, 30_000)
    if (result.code !== 0) throw new Error(explain(result.stderr))
    let data: unknown
    try { data = JSON.parse(result.stdout) } catch { throw new Error('无法解析媒体信息') }
    const info = parseProbe(data)
    if (!info.streams.length) throw new Error('文件里没有可识别的音视频流')
    return { path: file, ...info }
  }

  /**
   * `run` 的路径校验：从原始参数里找出所有像文件路径的项，逐个解析并
   * 执行与普通媒体输入输出相同的路径检查。无法识别的选项保持原样，交给 ffmpeg 报错。
   *
   * 判据是「不像选项」且「不是纯数字/时长」——这样 `-c copy`、`-crf 23`
   * 这类会被跳过，而 `in.m4s`、`/tmp/a.mp4` 会被校验。
   * 返回重写后的参数与最终输出路径（供结果统计大小）。
   */
  private async runPaths(root: string | null, args: string[]) {
    const rewritten = [...args]
    const isOption = (value: string) => value.startsWith('-')
    const looksLikeValue = (value: string) => !isOption(value) && !/^\d+(?:\.\d+)?$/.test(value) &&
      !/^\d{1,2}(?::\d{1,2}){1,2}(?:\.\d+)?$/.test(value) &&
      !/^[a-z0-9_]+=[^/\\]*$/i.test(value)
    let expectInput = false
    let output: string | undefined
    for (let index = 0; index < args.length; index++) {
      const arg = args[index]
      if (expectInput) {
        expectInput = false
        rewritten[index] = await this.input(root, arg)
        continue
      }
      if (arg === '-i') { expectInput = true; continue }
      if (arg.includes('/') || arg.includes('\\')) {
        checkCommandPath(arg, root ?? join(this.directory, 'media'))
        if (arg.split(/[\\/]/).includes('..')) throw new Error('媒体路径无效，请使用绝对路径')
      }
      if (!looksLikeValue(arg)) continue
      // 末尾的参数是输出：按输出规则校验，允许父目录不存在
      const last = args.slice(index + 1).every(item => isOption(item))
      if (last) {
        output = await this.output(root, arg, undefined, true)
        rewritten[index] = output
        continue
      }
      // 中间的绝对路径和已存在的文件同样按输入规则检查
      if (isAbsolute(arg) || await this.exists(root, arg)) rewritten[index] = await this.input(root, arg)
    }
    return { args: rewritten, output }
  }

  private async exists(root: string | null, raw: string) {
    for (const base of this.bases(root)) {
      if (await lstat(resolve(base, raw)).then(() => true, () => false)) return true
    }
    return false
  }

  async run(command: MediaCommand, spec: MediaSpec, ctx: MediaContext, timeoutMs: number,
    onProgress?: (ratio: number) => void) {
    if (command === 'probe') return this.probe(ctx.root, spec.input, ctx.signal)
    const prepared: MediaSpec = { ...spec, options: { ...spec.options } }
    const cleanup: string[] = []

    if (command === 'run') {
      const list = Array.isArray(spec.args) ? spec.args : []
      const raw = list.map(item => String(item))
      // 先做与路径无关的校验（协议、网址），避免落到「找不到文件」的误导性报错
      buildArgs('run', { args: raw })
      const resolved = await this.runPaths(ctx.root, raw)
      prepared.args = resolved.args
      prepared.output = resolved.output
    } else if (command === 'concat') {
      const files = Array.isArray(spec.inputs) ? spec.inputs : []
      if (files.length < 2) throw new Error('concat 至少需要两个输入文件')
      if (files.length > 50) throw new Error('一次最多拼接 50 个文件')
      prepared.inputs = []
      for (const file of files) prepared.inputs.push(await this.input(ctx.root, file))
      const listDir = await this.ensureDirectory(ctx.root, join(this.directory, 'media', `concat-${Date.now()}`), '拼接列表')
      cleanup.push(listDir)
      prepared.listFile = join(listDir, 'list.txt')
      await writeFile(prepared.listFile, prepared.inputs.map(file => `file '${file.replace(/'/g, "'\\''")}'`).join('\n') + '\n', { mode: 0o600 })
      prepared.output = await this.output(ctx.root, spec.output)
    } else if (command === 'frames') {
      const dir = await this.ensureDirectory(ctx.root, spec.output, '帧输出目录')
      // ffmpeg 自行展开模板并覆盖同名帧，先拒绝可能被跟随的链接。
      for (const name of await readdir(dir)) {
        if (/^frame-\d{4,}\.jpg$/i.test(name)) await this.files.inspect(join(dir, name), 'media')
      }
      prepared.input = await this.input(ctx.root, spec.input)
      prepared.pattern = join(dir, 'frame-%04d.jpg')
      prepared.output = prepared.pattern
    } else if (command === 'compose') {
      prepared.output = await this.output(ctx.root, spec.output)
      const source = spec.pattern ?? spec.input
      if (typeof source === 'string' && source.includes('%')) {
        const template = this.path(ctx.root, source, false)
        await this.input(ctx.root, dirname(template), '帧序列目录', true)
        prepared.pattern = template
      } else {
        const dir = await this.input(ctx.root, source, '帧序列目录', true)
        prepared.pattern = join(dir, 'frame-%04d.jpg')
      }
    } else if (command === 'merge') {
      prepared.input = await this.input(ctx.root, spec.input, '视频流')
      prepared.audio = await this.input(ctx.root, spec.audio, '音频流')
      if (prepared.input === prepared.audio) throw new Error('视频流与音频流不能是同一个文件')
      prepared.output = await this.output(ctx.root, spec.output, prepared.input)
      if (prepared.output === prepared.audio) throw new Error('输出文件不能与音频流相同')
    } else {
      prepared.input = await this.input(ctx.root, spec.input)
      prepared.output = await this.output(ctx.root, spec.output, prepared.input)
    }

    const plan = buildArgs(command, prepared)
    try {
      return await this.finish(command, plan.args, plan.needsDuration, prepared, ctx, timeoutMs, onProgress)
    } finally {
      for (const dir of cleanup) await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  private async finish(command: MediaCommand, args: string[], needsDuration: boolean | undefined, spec: MediaSpec,
    ctx: MediaContext, timeoutMs: number, onProgress?: (ratio: number) => void) {
    const binary = await this.binary('ffmpeg')
    let total = 0
    if (needsDuration && spec.input && spec.input.includes('.')) {
      total = await this.probe(ctx.root, spec.input, ctx.signal).then(info => info.duration ?? 0).catch(() => 0)
    }
    const started = Date.now()
    const result = await execute(binary, [...args, '-progress', 'pipe:1', '-nostats'], ctx.signal, timeoutMs,
      onProgress && total ? seconds => onProgress(Math.min(1, seconds / total)) : undefined)
    if (result.code !== 0) throw new Error(explain(result.stderr))
    const output = spec.output ?? ''
    const info = output && !output.includes('%') ? await stat(output).catch(() => null) : null
    return {
      ok: true, command, output, bytes: info?.size, ms: Date.now() - started,
      ...(total ? { mediaSeconds: Math.round(total * 100) / 100 } : {})
    }
  }
}
