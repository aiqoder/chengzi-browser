/**
 * 手动验收内置媒体能力：生成素材 → probe → 截帧 → GIF → 转码 → 拼接 → 帧序列。
 * 用法：node scripts/verify-media.mjs（需要先 npm run media:fetch）
 */
import { build } from 'esbuild'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

await build({
  entryPoints: ['src/main/ffmpeg.ts'], bundle: true, platform: 'node', format: 'cjs',
  outfile: '/tmp/media-bundle.cjs', external: ['electron'], logLevel: 'error'
})
const { Media } = await import('/tmp/media-bundle.cjs')
const dir = await mkdtemp(join(tmpdir(), 'cz-media-'))
const media = new Media(dir)
const ctx = { root: dir, signal: new AbortController().signal }
const ok = (label, value) => console.log(`✓ ${label}`, typeof value === 'string' ? value : JSON.stringify(value))

try {
  ok('二进制', await media.available())
  const ffmpeg = await media.binary('ffmpeg')
  const sample = join(dir, 'sample.mp4')
  const made = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=4',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', sample])
  if (made.status !== 0) throw new Error(`生成素材失败：${made.stderr}`)

  const info = await media.probe(dir, sample, ctx.signal)
  ok('probe', { duration: info.duration, hasVideo: info.hasVideo, hasAudio: info.hasAudio,
    video: info.streams[0], audio: info.streams[1] })

  ok('frame', await media.run('frame', { input: sample, output: 'poster.jpg', options: { at: '00:00:02' } }, ctx, 60_000))
  ok('gif', await media.run('gif', { input: sample, output: 'preview.gif', options: { fps: 8, start: 1, duration: 2, size: 320 } }, ctx, 60_000))
  ok('convert 720p', await media.run('convert', { input: sample, output: 'out/half.mp4', options: { size: 320 } }, ctx, 60_000))
  ok('audio', await media.run('audio', { input: sample, output: 'out/tone.mp3', options: { bitrate: 128 } }, ctx, 60_000))
  ok('clip copy', await media.run('clip', { input: sample, output: 'out/cut.mp4', options: { start: 1, duration: 1.5, copy: true } }, ctx, 60_000))
  ok('frames', await media.run('frames', { input: sample, output: 'frames', options: { fps: 1 } }, ctx, 60_000))
  ok('compose', await media.run('compose', { input: 'frames', output: 'out/back.mp4', options: { fps: 1 } }, ctx, 60_000))
  ok('concat', await media.run('concat', { output: 'out/joined.mp4', inputs: [sample, sample] }, ctx, 120_000))
  ok('image', await media.run('image', { input: 'poster.jpg', output: 'out/cover.png', options: { size: '128x128', fit: 'cover' } }, ctx, 60_000))

  // 通用 run：拆出 m4s 分片，再复用一个 mp4（DASH 视音频分离的典型场景）
  const partV = join(dir, 'part-v.m4s')
  const partA = join(dir, 'part-a.m4s')
  ok('run 拆视频流', await media.run('run', { args: ['-i', sample, '-an', '-c', 'copy', '-f', 'mp4', partV] }, ctx, 60_000))
  ok('run 拆音频流', await media.run('run', { args: ['-i', sample, '-vn', '-c', 'copy', '-f', 'mp4', partA] }, ctx, 60_000))
  ok('probe .m4s', { hasVideo: (await media.probe(dir, partV, ctx.signal)).hasVideo })
  const muxed = await media.run('run', {
    args: ['-i', partV, '-i', partA, '-c', 'copy', '-movflags', '+faststart', 'out/muxed.mp4']
  }, ctx, 60_000)
  ok('run 复用音视频', muxed)

  const gif = await readFile(join(dir, 'preview.gif'))
  ok('GIF 头', gif.subarray(0, 3).toString())
  const small = await media.probe(dir, 'out/half.mp4', ctx.signal)
  ok('转码后宽度', small.streams[0].width)
  ok('拼接后时长', (await media.probe(dir, 'out/joined.mp4', ctx.signal)).duration)

  for (const [label, command, spec] of [
    ['越界输入', 'probe', { input: '/etc/hosts' }],
    ['相对越界', 'convert', { input: '../../etc/passwd', output: 'x.mp4' }],
    ['覆盖输入', 'convert', { input: 'sample.mp4', output: 'sample.mp4' }],
    ['可执行后缀', 'convert', { input: 'sample.mp4', output: 'run.sh' }],
    ['播放列表', 'probe', { input: 'https://example.com/a.m3u8' }],
    ['run 网址输入', 'run', { args: ['-i', 'https://example.com/v.mp4', 'o.mp4'] }],
    ['run 改协议', 'run', { args: ['-protocol_whitelist', 'http', '-i', 'sample.mp4', 'o.mp4'] }],
    ['run 越界输出', 'run', { args: ['-i', 'sample.mp4', '/etc/out.mp4'] }]
  ]) {
    try {
      await media.run(command, spec, ctx, 5000)
      console.log(`✗ ${label} 未被拒绝`)
    } catch (error) { console.log(`✓ ${label} 已拒绝：${error.message}`) }
  }
} finally {
  const files = await stat(join(dir, 'out')).then(() => '保留输出目录').catch(() => '无输出')
  console.log(files, dir)
  await rm(dir, { recursive: true, force: true })
}
