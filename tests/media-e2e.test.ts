// node --experimental-strip-types --test tests/media-e2e.test.ts
// 需要本机已有内置二进制（npm run media:fetch）；缺失时整体跳过。
import { strict as assert } from 'node:assert'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { Media } from '../src/main/ffmpeg.ts'

const directory = await mkdtemp(join(tmpdir(), 'chengzi-media-'))
const media = new Media(directory)
const ready = await media.available()
const skip = !ready.ffmpeg || !ready.ffprobe
const context = { root: directory, signal: new AbortController().signal }
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64')

/** 造一段 2 秒视频：一张 PNG 当帧序列，按 1 fps 合成。 */
async function sample() {
  const source = join(directory, 'source.png')
  const frames = join(directory, 'frames')
  await mkdir(frames, { recursive: true })
  await writeFile(source, png)
  for (const index of [1, 2]) {
    await media.run('image', { input: source, output: join(frames, `frame-000${index}.jpg`) }, context, 30_000)
  }
  const file = join(directory, 'sample.mp4')
  await media.run('compose', { pattern: join(frames, 'frame-%04d.jpg'), output: file, options: { fps: 1 } }, context, 60_000)
  return file
}

after(() => rm(directory, { recursive: true, force: true }))

test('内置二进制齐全', { skip }, () => {
  assert.ok(ready.ffmpeg && ready.ffprobe)
})

test('probe 读出真实媒体信息', { skip }, async () => {
  const file = await sample()
  const info = await media.probe(directory, file, context.signal)
  assert.equal(info.hasVideo, true)
  assert.equal(info.streams[0].codec, 'h264')
  assert.ok((info.duration ?? 0) >= 1)
  assert.ok((info.size ?? 0) > 0)
})

test('路径沙箱：拒绝越界、播放列表和覆盖输入', { skip: !ready.ffmpeg }, async () => {
  await assert.rejects(() => media.run('probe', { input: join(tmpdir(), 'outside.mp4') }, context, 10_000), /只能位于|找不到/)
  await assert.rejects(() => media.run('probe', { input: 'https://example.com/a.m3u8' }, context, 10_000), /播放列表|不支持|找不到/)
  await assert.rejects(() => media.run('convert', { input: '../../etc/passwd', output: 'x.mp4' }, context, 10_000), /路径无效|不支持/)
  const source = join(directory, 'a.mp4')
  await writeFile(source, Buffer.alloc(16))
  await assert.rejects(() => media.run('convert', { input: source, output: source }, context, 10_000), /不能与输入文件相同/)
  await assert.rejects(() => media.run('convert', { input: source, output: 'run.sh' }, context, 10_000), /不支持的输出格式/)
})

test('截帧、GIF、转音频都产出真实文件', { skip }, async () => {
  const file = await sample()
  const frame = join(directory, 'poster.jpg')
  const gif = join(directory, 'preview.gif')
  const audio = join(directory, 'silent.mp3')
  await media.run('frame', { input: file, output: frame, options: { at: '00:00:01' } }, context, 60_000)
  await media.run('gif', { input: file, output: gif, options: { fps: 5, duration: 2, size: 240 } }, context, 60_000)
  // 无音轨的视频转音频应当报错而不是产出空文件
  await assert.rejects(() => media.run('audio', { input: file, output: audio }, context, 60_000))
  assert.ok((await stat(frame)).size > 0)
  assert.equal((await readFile(gif)).subarray(0, 3).toString(), 'GIF')
})

test('子目录输出会自动创建，且不越过工作目录', { skip }, async () => {
  const file = await sample()
  const nested = join(directory, 'out', 'nested', 'small.mp4')
  await media.run('convert', { input: file, output: nested, options: { size: 32 } }, context, 60_000)
  assert.ok((await stat(nested)).size > 0)
  const info = await media.probe(directory, nested, context.signal)
  assert.equal(info.streams[0].width, 32)
})

test('m4s 分片按内容识别，不靠扩展名', { skip }, async () => {
  const file = await sample()
  // 把 mp4 原样改名成 .m4s：容器没变，ffmpeg 应当照常读
  const fragment = join(directory, 'fragment.m4s')
  await writeFile(fragment, await readFile(file))
  const info = await media.probe(directory, fragment, context.signal)
  assert.equal(info.hasVideo, true)
  assert.equal(info.streams[0].codec, 'h264')
})

test('run 直接执行任意参数：把分离流复用成一个 mp4', { skip }, async () => {
  const file = await sample()
  // 先拆成「只有视频」「只有音频」两个分片，模拟 DASH 的做法
  const video = join(directory, 'part-v.m4s')
  const audio = join(directory, 'part-a.m4s')
  await media.run('run', { args: ['-i', file, '-an', '-c', 'copy', video] }, context, 60_000)
  await media.run('run', { args: ['-i', file, '-vn', '-c', 'copy', audio] }, context, 60_000)
  const merged = join(directory, 'merged.mp4')
  const result = await media.run('run', {
    args: ['-i', video, '-i', audio, '-c', 'copy', '-movflags', '+faststart', merged]
  }, context, 60_000)
  assert.ok(result.bytes && result.bytes > 0)
  const info = await media.probe(directory, merged, context.signal)
  assert.equal(info.hasVideo, true)
  assert.equal(info.hasAudio, true)
})

test('run 仍然受路径与协议约束', { skip: !ready.ffmpeg }, async () => {
  await assert.rejects(() => media.run('run', { args: ['-i', 'https://example.com/a.mp4', 'out.mp4'] }, context, 10_000),
    /必须是本地文件/)
  await assert.rejects(() => media.run('run', { args: ['-protocol_whitelist', 'http,file', '-i', 'a.mp4', 'out.mp4'] }, context, 10_000),
    /不允许修改协议白名单/)
  await assert.rejects(() => media.run('run', { args: ['-i', '../../etc/passwd', 'out.mp4'] }, context, 10_000),
    /路径无效|只能位于|找不到/)
  await assert.rejects(() => media.run('run', { args: [] }, context, 10_000), /参数数组/)
})
