/**
 * ffmpeg 命令的参数构建。这里只做纯计算：不碰文件系统、不启动进程，
 * 便于单测。所有选项都走白名单校验，模型不能把任意参数拼进命令行。
 */

export const mediaCommands = [
  'probe', 'convert', 'clip', 'audio', 'gif', 'frame', 'frames', 'compose', 'concat', 'merge', 'image', 'run'
] as const
export type MediaCommand = typeof mediaCommands[number]

export const mediaTitles: Record<MediaCommand, string> = {
  probe: '读取媒体信息',
  convert: '转码',
  clip: '剪辑片段',
  audio: '提取音频',
  gif: '制作 GIF',
  frame: '截取画面',
  frames: '导出帧',
  compose: '合成视频',
  concat: '拼接媒体',
  merge: '合并音视频',
  image: '处理图片',
  run: '自定义 ffmpeg 命令'
}

const videoOutputs = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm', '.avi'])
const audioOutputs = new Set(['.mp3', '.m4a', '.aac', '.wav', '.flac', '.ogg', '.opus'])
const imageOutputs = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp'])

/**
 * 能作为输入的扩展名。
 *
 * 这里不再当作安全边界：ffmpeg 按内容嗅探容器，`.m4s`（DASH 分片）、
 * `.dash`、无扩展名文件只要内容是 mp4 就能读。以前按扩展名拦截，反而
 * 把 B 站这类站点的正常分片挡在门外。真正的边界在别处——路径限定在
 * 工作目录/下载目录内，且 `-protocol_whitelist file` 禁止任何网络协议。
 * 保留这个集合只用于「提示可用格式」，不参与拒绝。
 */
export const mediaInputs = new Set([
  ...videoOutputs, ...audioOutputs, ...imageOutputs, '.gif',
  '.ts', '.mpg', '.mpeg', '.flv', '.wmv', '.3gp', '.ogv', '.oga', '.wma', '.aiff', '.aif',
  '.tif', '.tiff', '.heic', '.avif', '.m4s', '.dash', '.m4f', '.cmfv', '.cmfa'
])

/** 能作为输出的扩展名。 */
export const mediaOutputs = new Set([...videoOutputs, ...audioOutputs, ...imageOutputs, '.gif'])

/**
 * 媒体容器扩展名（含中间分片）。`run` 用它做输出校验：允许写出 `.m4s`、
 * `.ts` 这类中间文件，但不允许 `.sh`、`.exe` 等可执行后缀。
 */
export const mediaContainers = new Set([...mediaInputs, '.m4s', '.dash', '.m4f', '.cmfv', '.cmfa'])

/** 播放列表会去拉网络流，直接拒绝，提示先下载。 */
export const playlists = new Set(['.m3u8', '.m3u', '.mpd', '.pls'])

export type MediaOptions = Record<string, unknown>

export interface MediaSpec {
  input?: string
  output?: string
  /** merge 的音频流；其他命令不用 */
  audio?: string
  inputs?: string[]
  options?: MediaOptions
  /** concat 用的列表文件，由调用方写入本地 */
  listFile?: string
  /** frames 的输出文件名模板，如 /dir/%04d.png */
  pattern?: string
  /** run 命令的原始参数（不含 ffmpeg 本身），按顺序原样传递 */
  args?: string[]
}

/** ffmpeg 工具的参数。timeoutMs 是调用超时，不属于 ffmpeg 选项。 */
export interface MediaRequest {
  command: string
  input?: string
  output?: string
  audio?: string
  inputs?: string[]
  args?: string[]
  pattern?: string
  options?: MediaOptions
}

/** 把工具参数收成 MediaSpec。compose 的 pattern 含 % 时当作帧文件名模板。 */
export function mediaSpecFrom(args: MediaRequest): MediaSpec {
  const raw = args.options
  const options = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {}
  delete options.timeoutMs
  const command = args.command
  if (command === 'probe') return { input: args.input ?? '', options }
  if (command === 'run') return { args: (args.args ?? []).map(item => String(item)), options }
  if (command === 'concat') return { output: args.output ?? '', inputs: (args.inputs ?? []).map(item => String(item)), options }
  if (command === 'merge') {
    return { input: args.input ?? '', audio: args.audio ?? '', output: args.output ?? '', options }
  }
  if (command === 'frames') return { input: args.input ?? '', output: args.output ?? '', options }
  if (command === 'compose') {
    const source = args.pattern ?? args.input ?? ''
    return { output: args.output ?? '', options, ...(source.includes('%') ? { pattern: source } : { input: source }) }
  }
  return { input: args.input ?? '', output: args.output ?? '', options }
}

export interface MediaPlan {
  command: MediaCommand
  args: string[]
  /** 需要先探测输入时长，用于进度百分比 */
  needsDuration?: boolean
}

const base = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y']

function fail(message: string): never {
  throw new Error(message)
}

function text(value: unknown, name: string) {
  if (typeof value !== 'string' || !value.trim()) fail(`${name} 需要非空文本`)
  return value.trim()
}

function number(value: unknown, name: string, min: number, max: number) {
  const result = typeof value === 'string' ? Number(value) : value
  if (typeof result !== 'number' || !Number.isFinite(result) || result < min || result > max) {
    fail(`${name} 需要在 ${min}–${max} 之间`)
  }
  return result
}

function optional<T>(value: unknown, read: (value: unknown) => T) {
  return value === undefined || value === null || value === '' ? undefined : read(value)
}

/** ffmpeg 的时间写法：秒数或 时:分:秒。 */
export function stamp(value: unknown, name = '时间') {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0 || value > 6 * 3600) fail(`${name} 需要在 0–21600 秒之间`)
    return value.toFixed(3)
  }
  const raw = text(value, name)
  if (/^\d+(?:\.\d+)?$/.test(raw)) return stamp(Number(raw), name)
  if (!/^\d{1,2}(?::\d{1,2}){1,2}(?:\.\d+)?$/.test(raw)) fail(`${name} 请写成秒数或 00:01:30`)
  return raw
}

export function extension(file: string) {
  const match = /\.[^./\\]+$/.exec(file)
  return match ? match[0].toLowerCase() : ''
}

const presets: Record<string, number> = { high: 19, medium: 23, low: 28 }

function crf(value: unknown) {
  if (value === undefined || value === null) return 23
  if (typeof value === 'string' && presets[value] !== undefined) return presets[value]
  return number(value, 'quality（越小越清晰）', 0, 51)
}

const namedSizes: Record<string, [number, number]> = {
  '360p': [640, 360], '480p': [854, 480], '720p': [1280, 720],
  '1080p': [1920, 1080], '1440p': [2560, 1440], '2160p': [3840, 2160]
}

/** 只给宽度时按比例取偶数高度；给具体宽高时按 fit 处理。 */
function sizeOf(value: unknown, name = '尺寸') {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value === 'number') return { size: [number(value, name, 16, 7680), -2] as const, named: false }
  const raw = text(value, name).toLowerCase()
  if (namedSizes[raw]) return { size: namedSizes[raw], named: true }
  const match = /^(\d{2,5})x(\d{2,5})$/.exec(raw)
  if (!match) fail(`${name} 请写成 720p、1080p 或 1280x720`)
  return { size: [number(Number(match[1]), '宽度', 16, 7680), number(Number(match[2]), '高度', 16, 4320)] as const, named: false }
}

/** 命名档位（720p 等）按比例缩进框内，不拉伸画面。 */
function scaleFilter(options: MediaOptions) {
  const found = sizeOf(options.size ?? options.scale)
  if (!found) return ''
  const [width, height] = found.size
  if (height === -2) return `scale=${width}:-2`
  if (found.named) return `scale=${width}:${height}:force_original_aspect_ratio=decrease`
  return `scale=${width}:${height}`
}

/** 图片按 contain（留边）/ cover（裁切）/ stretch（拉伸）适配。 */
function imageFilter(options: MediaOptions) {
  const width = optional(options.width, value => number(value, '宽度', 16, 7680))
  const height = optional(options.height, value => number(value, '高度', 16, 4320))
  const found = sizeOf(options.size ?? options.scale)
  if (!found) return width ? `scale=${width}:-2` : ''
  const [w, h] = found.size
  if (h === -2) return `scale=${w}:-2`
  const fit = String(options.fit ?? (found.named ? 'contain' : 'stretch'))
  if (fit === 'cover') return `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}`
  if (fit === 'stretch') return `scale=${w}:${h}`
  const background = String(options.background ?? '')
  const color = /^#?[0-9a-f]{6}$/i.test(background) ? background.replace('#', '0x') : 'black'
  return `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=${color}`
}

function bitrate(value: unknown) {
  if (value === undefined || value === null || value === '') return ''
  if (typeof value === 'number') return `${number(value, '码率', 8, 100_000)}k`
  const raw = text(value, '码率')
  if (!/^\d{2,6}k?$/.test(raw)) fail('码率请写成 192k 或 2000')
  return raw.endsWith('k') ? raw : `${raw}k`
}

function speedOf(options: MediaOptions) {
  return optional(options.speed, value => number(value, '倍速', 0.25, 4)) ?? 1
}

/** atempo 单次只支持 0.5–2，超出要串联。 */
function atempo(speed: number) {
  const parts: string[] = []
  let rest = speed
  while (rest > 2) { parts.push('atempo=2'); rest /= 2 }
  while (rest < 0.5) { parts.push('atempo=0.5'); rest /= 0.5 }
  parts.push(`atempo=${Number(rest.toFixed(4))}`)
  return parts.join(',')
}

function filters(options: MediaOptions, speed: number) {
  const list: string[] = []
  if (speed !== 1) list.push(`setpts=${Number((1 / speed).toFixed(5))}*PTS`)
  const fps = optional(options.fps, value => number(value, 'fps', 1, 120))
  if (fps) list.push(`fps=${fps}`)
  const resize = scaleFilter(options)
  if (resize) list.push(resize)
  return list
}

function inputOptions(options: MediaOptions) {
  const list: string[] = ['-protocol_whitelist', 'file']
  const start = optional(options.start, value => stamp(value, '开始时间'))
  if (start) list.push('-ss', start)
  return list
}

function durationOptions(options: MediaOptions) {
  const duration = optional(options.duration, value => stamp(value, '时长'))
  return duration ? ['-t', duration] : []
}

function videoCodec(ext: string, quality: number, options: MediaOptions) {
  const rate = bitrate(options.bitrate)
  if (ext === '.webm') {
    return ['-c:v', 'libvpx-vp9', '-row-mt', '1', '-cpu-used', '4', ...(rate ? ['-b:v', rate] : ['-crf', String(quality), '-b:v', '0']),
      '-c:a', 'libopus', '-b:a', '128k']
  }
  if (ext === '.avi') {
    return ['-c:v', 'mpeg4', '-q:v', String(Math.min(31, Math.max(2, Math.round(quality / 2)))),
      '-c:a', 'libmp3lame', '-b:a', '192k']
  }
  return ['-c:v', 'libx264', '-preset', 'veryfast', ...(rate ? ['-b:v', rate] : ['-crf', String(quality)]),
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k',
    ...(['.mp4', '.mov', '.m4v'].includes(ext) ? ['-movflags', '+faststart'] : [])]
}

function audioCodec(ext: string, options: MediaOptions) {
  const rate = bitrate(options.bitrate) || '192k'
  const channels = optional(options.channels, value => number(value, '声道数', 1, 8))
  const sampleRate = optional(options.sampleRate, value => number(value, '采样率', 8000, 192_000))
  const codec = ext === '.mp3' ? ['-c:a', 'libmp3lame']
    : ext === '.m4a' || ext === '.aac' ? ['-c:a', 'aac']
      : ext === '.wav' ? ['-c:a', 'pcm_s16le']
        : ext === '.flac' ? ['-c:a', 'flac']
          : ext === '.opus' ? ['-c:a', 'libopus']
            : ['-c:a', 'libvorbis']
  const lossless = ext === '.flac' || ext === '.wav'
  return ['-vn', ...codec, ...(lossless ? [] : ['-b:a', rate]),
    ...(channels ? ['-ac', String(channels)] : []), ...(sampleRate ? ['-ar', String(sampleRate)] : [])]
}

function imageCodec(ext: string, options: MediaOptions) {
  const quality = number(options.quality ?? 80, 'quality', 1, 100)
  if (ext === '.webp') return ['-c:v', 'libwebp', '-quality', String(Math.round(quality))]
  if (ext === '.png') return ['-c:v', 'png']
  if (ext === '.bmp') return ['-c:v', 'bmp']
  return ['-c:v', 'mjpeg', '-q:v', String(Math.max(2, Math.round(31 - 29 * quality / 100)))]
}

function kindOf(file: string) {
  const ext = extension(file)
  if (videoOutputs.has(ext)) return 'video' as const
  if (audioOutputs.has(ext)) return 'audio' as const
  if (imageOutputs.has(ext)) return 'image' as const
  return fail(`不支持的输出格式 ${ext || '（无扩展名）'}，可用 mp4、webm、mp3、wav、gif、png、jpg、webp 等`)
}

/** GIF 两遍调色板：先 palettegen 再 paletteuse，比默认 256 色好得多。 */
function gifArgs(input: string, output: string, options: MediaOptions): string[] {
  const fps = number(options.fps ?? 12, 'fps', 1, 50)
  const colors = number(options.colors ?? 200, '颜色数', 2, 256)
  const found = sizeOf(options.size ?? options.scale ?? options.width) ?? { size: [480, -2] as const, named: false }
  const [width, height] = found.size
  const resize = height === -2 ? `scale=${width}:-2`
    : `scale=${width}:${height}:force_original_aspect_ratio=decrease`
  const start = optional(options.start, value => stamp(value, '开始时间'))
  const duration = optional(options.duration, value => stamp(value, '时长'))
  const chain = `fps=${fps},${resize},split[a][b];[a]palettegen=max_colors=${colors}:stats_mode=diff[p];` +
    `[b][p]paletteuse=dither=bayer:bayer_scale=3`
  return [...base, '-protocol_whitelist', 'file', ...(start ? ['-ss', start] : []), '-i', input,
    ...(duration ? ['-t', duration] : []), '-filter_complex', chain, '-loop', '0', output]
}

/**
 * 通用的 `run`：把模型给的参数原样交给 ffmpeg。
 *
 * 这里不解析语义，只做两件事：
 * 1. 拒绝能联网/读写任意位置的参数（`-protocol_whitelist` 由调用方强制注入，
 *    试图改写它或传网址输入一律拒绝）；
 * 2. 保证 `-y` 存在且排在前面，避免 ffmpeg 卡在「是否覆盖」的交互上。
 *
 * 路径仍由调用方在落盘前校验，因此这里只处理参数文本。
 */
function runArgs(spec: MediaSpec): string[] {
  const list = Array.isArray(spec.args) ? spec.args.map(item => String(item)) : []
  if (!list.length) fail('run 需要一个参数数组，例如 ["-i","in.m4s","-c","copy","out.mp4"]')
  if (list.length > 200) fail('run 的参数过多（上限 200 项）')
  for (const arg of list) {
    if (arg.length > 2000) fail('run 的单个参数过长')
    if (arg.includes('\0')) fail('run 的参数包含非法字符')
  }
  // 任何试图放开协议的写法都不允许：命令里已注入 -protocol_whitelist file
  if (list.some(arg => /^-protocol_whitelist$/i.test(arg) || /^-protocols$/i.test(arg))) {
    fail('run 不允许修改协议白名单（已固定为本地文件）')
  }
  // 输入只能是本地文件：先在这里挡掉网址，避免落到「找不到文件」的误导性报错
  const joined = list.join(' ')
  const probe = /-i\s+(\S+)/gi
  let match: RegExpExecArray | null
  while ((match = probe.exec(joined))) {
    const source = match[1]
    if (/^[a-z][\w+.-]*:\/\//i.test(source) && !/^file:/i.test(source)) {
      fail('run 的输入必须是本地文件，不能是网址；请先下载到本地')
    }
  }
  return [...base, '-protocol_whitelist', 'file', ...list]
}

function concatArgs(spec: MediaSpec): string[] {
  const output = text(spec.output, '输出文件')
  const options = spec.options ?? {}
  const list = ['-f', 'concat', '-safe', '0', '-i', text(spec.listFile, '列表文件')]
  if (options.copy !== false) return [...base, ...list, '-c', 'copy', '-avoid_negative_ts', 'make_zero', output]
  const kind = kindOf(output)
  const codecs = kind === 'audio' ? audioCodec(extension(output), options)
    : kind === 'image' ? imageCodec(extension(output), options)
      : videoCodec(extension(output), crf(options.quality), options)
  return [...base, ...list, ...codecs, output]
}

/**
 * DASH 音视频合并：B 站这类站点的视频流与音频流是分开的两个文件。
 *
 * 这一步是网页视频下载最常见的收尾动作，模型此前只能自己拼 `run([...])`，
 * 拼错一次就白等一轮。默认流拷贝（不重新编码，秒级完成），
 * `transcode: true` 时把视频转成 H.264 + AAC，兼容性更好但要花几分钟。
 */
function mergeArgs(spec: MediaSpec): string[] {
  const video = text(spec.input, '视频流')
  const audio = text(spec.audio, '音频流')
  const output = text(spec.output, '输出文件')
  const options = spec.options ?? {}
  const ext = extension(output)
  kindOf(output)
  const size = optional(options.size, value => sizeOf(value, '尺寸'))
  const resize = size
    ? size.size[1] === -2 ? `scale=${size.size[0]}:-2` : `scale=${size.size[0]}:${size.size[1]}`
    : ''
  const start = optional(options.start, value => stamp(value, '开始时间'))
  const duration = optional(options.duration, value => stamp(value, '时长'))
  const copy = options.transcode !== true
  const maps = [
    '-map', '0:v:0', '-map', '1:a:0',
    ...(copy ? [] : ['-map_metadata', '-1'])
  ]
  const codecs = copy
    ? ['-c', 'copy', '-avoid_negative_ts', 'make_zero']
    : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf(options.quality)),
      '-pix_fmt', 'yuv420p', ...(resize ? ['-vf', resize] : []),
      '-c:a', 'aac', '-b:a', bitrate(options.bitrate) || '160k']
  return [...base, '-protocol_whitelist', 'file',
    ...(start ? ['-ss', start] : []), '-i', video, ...(start ? ['-ss', start] : []), '-i', audio,
    ...(duration ? ['-t', duration] : []),
    ...maps, ...codecs,
    ...(['.mp4', '.mov', '.m4v'].includes(ext) ? ['-movflags', '+faststart'] : []), output]
}

export function buildArgs(command: MediaCommand, spec: MediaSpec): MediaPlan {
  const options = spec.options ?? {}
  if (command === 'probe') return { command, args: [] }
  if (command === 'run') return { command, args: runArgs(spec) }
  if (command === 'merge') return { command, args: mergeArgs(spec) }
  if (command === 'concat') {
    if (!spec.inputs?.length) fail('concat 需要至少一个输入文件')
    return { command, args: concatArgs(spec) }
  }
  if (command === 'compose') {
    const fps = number(options.fps ?? 30, 'fps', 1, 60)
    const output = text(spec.output, '输出文件')
    const source = spec.listFile
      ? ['-f', 'concat', '-safe', '0', '-i', spec.listFile]
      : ['-framerate', String(fps), '-i', text(spec.pattern, '帧序列')]
    const resize = scaleFilter(options)
    return {
      command,
      args: [...base, ...source, ...(resize ? ['-vf', resize] : []),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf(options.quality)),
        '-pix_fmt', 'yuv420p',
        ...(['.mp4', '.mov', '.m4v'].includes(extension(output)) ? ['-movflags', '+faststart'] : []), output]
    }
  }
  if (command === 'frames') {
    const fps = number(options.fps ?? 2, 'fps', 0.01, 60)
    const limit = optional(options.limit, value => number(value, '帧数上限', 1, 2000))
    const resize = scaleFilter(options)
    const chain = [`fps=${fps}`, ...(resize ? [resize] : [])].join(',')
    return {
      command, needsDuration: true,
      args: [...base, ...inputOptions(options), '-i', text(spec.input, '输入文件'), ...durationOptions(options),
        '-vf', chain, ...(limit ? ['-frames:v', String(limit)] : []), '-q:v', '3', text(spec.pattern, '输出模板')]
    }
  }
  const input = text(spec.input, '输入文件')
  const output = text(spec.output, '输出文件')
  const ext = extension(output)
  if (command === 'gif' || ext === '.gif') return { command: 'gif', args: gifArgs(input, output, options), needsDuration: true }
  const kind = kindOf(output)

  if (command === 'frame') {
    const at = optional(options.at ?? options.start, value => stamp(value, '时间点')) ?? '0'
    const resize = scaleFilter(options) || (optional(options.width, value => `scale=${number(value, '宽度', 16, 7680)}:-2`) ?? '')
    return {
      command, needsDuration: true,
      args: [...base, '-protocol_whitelist', 'file', '-ss', at, '-i', input, '-frames:v', '1',
        ...(resize ? ['-vf', resize] : []), ...imageCodec(ext, options), output]
    }
  }

  if (command === 'clip') {
    const copy = options.copy === true
    return {
      command, needsDuration: !copy,
      args: [...base, ...inputOptions(options), '-i', input, ...durationOptions(options),
        ...(copy ? ['-c', 'copy', '-avoid_negative_ts', 'make_zero'] : videoCodec(ext, crf(options.quality), options)),
        ...(copy ? [] : ['-map_metadata', '-1']), output]
    }
  }

  if (command === 'audio') {
    return {
      command, needsDuration: true,
      args: [...base, ...inputOptions(options), '-i', input, ...durationOptions(options),
        ...audioCodec(ext, options), '-map_metadata', '-1', output]
    }
  }

  if (command === 'image') {
    const chain = imageFilter(options)
    return {
      command,
      args: [...base, '-protocol_whitelist', 'file', '-i', input, '-frames:v', '1',
        ...(chain ? ['-vf', chain] : []), ...imageCodec(ext, options), output]
    }
  }

  // convert：按输出扩展名选编码器
  const speed = speedOf(options)
  const chain = kind === 'video' ? filters(options, speed) : []
  const audioChain = speed !== 1 ? ['-af', atempo(speed)] : []
  const mute = options.audio === false || options.mute === true
  return {
    command, needsDuration: true,
    args: [...base, ...inputOptions(options), '-i', input, ...durationOptions(options),
      ...(chain.length ? ['-vf', chain.join(',')] : []), ...audioChain,
      ...(kind === 'video' ? videoCodec(ext, crf(options.quality), options)
        : kind === 'audio' ? audioCodec(ext, options) : imageCodec(ext, options)),
      ...(kind === 'video' && mute ? ['-an'] : []),
      ...(kind === 'video' ? ['-map_metadata', '-1'] : []), output]
  }
}

function finite(value: unknown) {
  const result = Number(value)
  return Number.isFinite(result) && result >= 0 ? result : undefined
}

/** 把 ffprobe 的 JSON 压成模型真正需要的形状。 */
export function parseProbe(data: unknown) {
  const root = (data ?? {}) as { format?: Record<string, unknown>; streams?: Record<string, unknown>[] }
  const format = root.format ?? {}
  const fps = (value: unknown) => {
    const [a, b] = String(value ?? '').split('/').map(Number)
    if (!Number.isFinite(a)) return undefined
    const result = b && Number.isFinite(b) ? a / b : a
    return result > 0 && result < 1000 ? Math.round(result * 100) / 100 : undefined
  }
  const streams = (root.streams ?? []).map(stream => {
    const type = String(stream.codec_type ?? '')
    const codec = String(stream.codec_name ?? '未知')
    if (type === 'video') {
      const rotation = (stream.side_data_list as { rotation?: number }[] | undefined)
        ?.map(item => item.rotation).find(value => typeof value === 'number')
      return {
        type, codec, width: Number(stream.width) || undefined, height: Number(stream.height) || undefined,
        fps: fps(stream.avg_frame_rate) ?? fps(stream.r_frame_rate),
        duration: finite(stream.duration), bitrate: finite(stream.bit_rate),
        rotation: rotation ?? (Number((stream.tags as Record<string, unknown> | undefined)?.rotate) || undefined)
      }
    }
    if (type === 'audio') {
      return {
        type, codec, sampleRate: Number(stream.sample_rate) || undefined,
        channels: Number(stream.channels) || undefined,
        duration: finite(stream.duration), bitrate: finite(stream.bit_rate)
      }
    }
    return { type, codec }
  })
  const duration = finite(format.duration) ?? streams.map(item => item.duration).find(value => value !== undefined)
  return {
    duration, format: String(format.format_name ?? '未知'),
    size: finite(format.size), bitrate: finite(format.bit_rate), streams,
    hasVideo: streams.some(item => item.type === 'video'),
    hasAudio: streams.some(item => item.type === 'audio')
  }
}
