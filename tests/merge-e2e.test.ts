// node --experimental-strip-types --test tests/merge-e2e.test.ts
//
// 需要本机已有内置二进制（npm run media:fetch）；缺失时整体跳过。
// ffmpeg.ts 用的是无扩展名的相对导入，node 的 strip-types 解析不了，
// 所以这里先用 esbuild 打成 CJS 再动态 import。
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { build } from 'esbuild'

interface Instance {
  available: () => Promise<{ ffmpeg: boolean; ffprobe: boolean }>
  binary: (name: 'ffmpeg' | 'ffprobe') => Promise<string>
  run: (command: string, spec: object, ctx: object, timeout: number) => Promise<{ bytes?: number }>
  probe: (root: string | null, input: string, signal: AbortSignal) => Promise<{
    streams: { codec: string; width?: number }[]; hasVideo: boolean; hasAudio: boolean
  }>
}

// 顶层 await：node:test 的 skip 在注册时就要知道结果，放进 before() 里会晚一步
const directory = await mkdtemp(join(tmpdir(), 'cz-merge-'))
const bundle = join(directory, 'ffmpeg.cjs')
await build({
  entryPoints: ['src/main/ffmpeg.ts'], bundle: true, platform: 'node', format: 'cjs',
  outfile: bundle, external: ['electron'], logLevel: 'error'
})
const { Media } = await import(bundle) as { Media: new (dir: string) => Instance }
const media = new Media(directory)
const ready = await media.available()

after(() => rm(directory, { recursive: true, force: true }))

const skip = !ready.ffmpeg || !ready.ffprobe
const ctx = { root: directory, signal: new AbortController().signal }

/** 用内置 ffmpeg 造一段 2 秒、带音轨的测试视频。 */
async function sample() {
  const file = join(directory, 'sample.mp4')
  const binary = await media.binary('ffmpeg')
  const made = spawnSync(binary, ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file])
  assert.equal(made.status, 0, String(made.stderr))
  return file
}

/** 拆成「只有视频」「只有音频」两个 m4s，模拟 DASH 的做法。 */
async function dashParts() {
  const file = await sample()
  const video = join(directory, 'part-v.m4s')
  const audio = join(directory, 'part-a.m4s')
  // 写出 .m4s 要显式指定容器，ffmpeg 不会按扩展名猜
  await media.run('run', { args: ['-i', file, '-an', '-c', 'copy', '-f', 'mp4', video] }, ctx, 60_000)
  await media.run('run', { args: ['-i', file, '-vn', '-c', 'copy', '-f', 'mp4', audio] }, ctx, 60_000)
  return { file, video, audio }
}

test('merge 把分离的音视频流合成一个可播放 mp4（默认流拷贝）', { skip }, async () => {
  const { video, audio } = await dashParts()
  const merged = join(directory, 'merged.mp4')
  const result = await media.run('merge', { input: video, audio, output: merged }, ctx, 60_000)
  assert.ok(result.bytes && result.bytes > 0)
  const info = await media.probe(directory, merged, ctx.signal)
  assert.equal(info.hasVideo, true)
  assert.equal(info.hasAudio, true)
})

test('merge transcode 能把 AV1 之类转成 H.264 + AAC', { skip }, async () => {
  const { video, audio } = await dashParts()
  const encoded = join(directory, 'transcoded.mp4')
  await media.run('merge', {
    input: video, audio, output: encoded, options: { transcode: true, size: 96 }
  }, ctx, 120_000)
  const info = await media.probe(directory, encoded, ctx.signal)
  assert.equal(info.streams[0].codec, 'h264')
  assert.deepEqual(info.streams.map(item => item.codec).includes('aac'), true)
})

test('merge 拒绝同一文件两路输入、缺音频与可执行后缀', { skip: !ready.ffmpeg }, async () => {
  const { video, audio } = await dashParts()
  await assert.rejects(() => media.run('merge', { input: video, audio: video, output: join(directory, 'x.mp4') }, ctx, 10_000),
    /不能是同一个文件/)
  await assert.rejects(() => media.run('merge', { input: video, audio: 'missing.m4s', output: 'x.mp4' }, ctx, 10_000),
    /找不到音频流/)
  await assert.rejects(() => media.run('merge', { input: video, audio, output: 'x.exe' }, ctx, 10_000),
    /不支持的输出格式/)
})

test('相对路径先按工作目录找，再落到下载/媒体目录', { skip }, async () => {
  const file = await sample()
  // media 目录里的文件名可以用相对路径直接访问，输出也写在同一处
  const detached = { root: null, signal: ctx.signal }
  await media.run('convert', { input: file, output: join(directory, 'media', 'rel-in.mp4'), options: { size: 32 } }, ctx, 60_000)
  await media.run('convert', { input: 'rel-in.mp4', output: 'rel-out.mp4', options: { size: 48 } }, detached, 60_000)
  const info = await media.probe(null, 'rel-out.mp4', ctx.signal)
  assert.equal(info.streams[0].width, 48)
})

test('会话工作目录 downloads/日期/会话id 里的相对路径双向可用', { skip }, async () => {
  const file = await sample()
  const session = join(directory, 'downloads', '2026-12-14', 'session-id')
  await mkdir(session, { recursive: true })
  const local = join(session, 'in.mp4')
  await media.run('convert', { input: file, output: local, options: { size: 64 } }, ctx, 60_000)
  const scoped = { root: session, signal: ctx.signal }
  await media.run('convert', { input: 'in.mp4', output: 'session.mp4', options: { size: 48 } }, scoped, 60_000)
  assert.ok((await stat(join(session, 'session.mp4'))).size > 0)
  // 刚生成的文件立刻能用相对路径 probe 回来（以前输入只看 downloads、输出写 media，必失败）
  const info = await media.probe(session, 'session.mp4', ctx.signal)
  assert.equal(info.streams[0].width, 48)
})
