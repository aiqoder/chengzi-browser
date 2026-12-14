// node --experimental-strip-types --test tests/media.test.ts
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { buildArgs, parseProbe, stamp, extension } from '../src/main/ffmpeg-args.ts'

test('时间写法只接受秒数或 时:分:秒', () => {
  assert.equal(stamp(3), '3.000')
  assert.equal(stamp('3.5'), '3.500')
  assert.equal(stamp('00:01:30'), '00:01:30')
  assert.throws(() => stamp('-1'))
  assert.throws(() => stamp('1:2:3:4'))
  assert.throws(() => stamp(99_999))
})

test('扩展名按最后一段取，大小写不敏感', () => {
  assert.equal(extension('/a/b/Movie.MP4'), '.mp4')
  assert.equal(extension('noext'), '')
})

test('转码按输出格式选编码器，并拒绝任意参数', () => {
  const plan = buildArgs('convert', { input: '/in.mov', output: '/out.mp4', options: { size: '720p' } })
  assert.ok(plan.args.includes('libx264'))
  assert.ok(plan.args.some(arg => arg.startsWith('scale=1280:720')))
  assert.ok(plan.args.includes('-crf'))
  assert.equal(plan.args.at(-1), '/out.mp4')
  const webm = buildArgs('convert', { input: '/in.mp4', output: '/out.webm' })
  assert.ok(webm.args.includes('libvpx-vp9'))
  const mp3 = buildArgs('convert', { input: '/in.mp4', output: '/out.mp3', options: { bitrate: 320 } })
  assert.ok(mp3.args.includes('libmp3lame'))
  assert.ok(mp3.args.includes('320k'))
  assert.throws(() => buildArgs('convert', { input: '/in.mp4', output: '/out.exe' }), /不支持的输出格式/)
})

test('倍速超过 2 倍时串联 atempo，避免 ffmpeg 报参数越界', () => {
  const plan = buildArgs('convert', { input: '/in.mp4', output: '/out.mp4', options: { speed: 4 } })
  const audio = plan.args[plan.args.indexOf('-af') + 1]
  assert.equal(audio, 'atempo=2,atempo=2')
  const video = plan.args[plan.args.indexOf('-vf') + 1]
  assert.match(video, /setpts=0\.25\*PTS/)
})

test('剪辑 copy 模式不重新编码，并禁用网络协议', () => {
  const plan = buildArgs('clip', { input: '/in.mp4', output: '/out.mp4', options: { start: '00:00:10', duration: 5, copy: true } })
  assert.ok(plan.args.includes('-c'))
  assert.ok(plan.args.includes('copy'))
  assert.ok(plan.args.includes('00:00:10'))
  assert.equal(plan.needsDuration, false)
  const encoded = buildArgs('clip', { input: '/in.mp4', output: '/out.mp4', options: { start: 1, duration: 2 } })
  assert.ok(encoded.args.includes('libx264'))
  assert.equal(encoded.needsDuration, true)
})

test('GIF 用两遍调色板而不是默认单遍', () => {
  const plan = buildArgs('gif', { input: '/in.mp4', output: '/out.gif', options: { fps: 10, start: 2, duration: 3 } })
  const chain = plan.args[plan.args.indexOf('-filter_complex') + 1]
  assert.match(chain, /palettegen/)
  assert.match(chain, /paletteuse/)
  assert.ok(plan.args.includes('-loop'))
})

test('帧导出写入目录模板，compose 反向读回', () => {
  const frames = buildArgs('frames', { input: '/in.mp4', pattern: '/dir/frame-%04d.jpg', output: '/dir/frame-%04d.jpg', options: { fps: 1 } })
  assert.equal(frames.args.at(-1), '/dir/frame-%04d.jpg')
  assert.ok(frames.args.includes('fps=1'))
  const compose = buildArgs('compose', { pattern: '/dir/frame-%04d.jpg', output: '/out.mp4', options: { fps: 24 } })
  assert.ok(compose.args.includes('-framerate'))
  assert.ok(compose.args.includes('/dir/frame-%04d.jpg'))
})

test('拼接默认流拷贝，可要求重新编码', () => {
  const copy = buildArgs('concat', { listFile: '/tmp/list.txt', output: '/out.mp4', inputs: ['/a.mp4', '/b.mp4'] })
  assert.ok(copy.args.includes('copy'))
  const encoded = buildArgs('concat', { listFile: '/tmp/list.txt', output: '/out.mp4', inputs: ['/a.mp4', '/b.mp4'], options: { copy: false } })
  assert.ok(encoded.args.includes('libx264'))
})

test('参数越界直接报错，不把原始值拼进命令行', () => {
  assert.throws(() => buildArgs('convert', { input: '/in.mp4', output: '/out.mp4', options: { fps: 0 } }), /fps/)
  assert.throws(() => buildArgs('convert', { input: '/in.mp4', output: '/out.mp4', options: { size: 'huge' } }), /尺寸/)
  assert.throws(() => buildArgs('convert', { input: '/in.mp4', output: '/out.mp4', options: { bitrate: 'lots' } }), /码率/)
})

test('ffprobe 输出压成模型可用的形状', () => {
  const info = parseProbe({
    format: { duration: '12.5', format_name: 'mov,mp4', size: '1024', bit_rate: '800000' },
    streams: [
      { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, avg_frame_rate: '30000/1001', duration: '12.5' },
      { codec_type: 'audio', codec_name: 'aac', sample_rate: '44100', channels: 2, channel_layout: 'stereo' }
    ]
  })
  assert.equal(info.duration, 12.5)
  assert.equal(info.hasVideo, true)
  assert.equal(info.hasAudio, true)
  assert.equal(info.streams[0].fps, 29.97)
  assert.equal(info.streams[1].sampleRate, 44100)
  assert.equal(info.streams[0].width, 1920)
})

test('run 原样传递任意参数，并强制本地文件协议', () => {
  const input = ['-i', '/in.m4s', '-i', '/a.m4s', '-c', 'copy', '/out.mp4']
  const plan = buildArgs('run', { args: input })
  // 参数顺序与内容原样保留（末尾整段一致），且注入了本地协议白名单
  assert.deepEqual(plan.args.slice(-input.length), input)
  assert.equal(plan.args[plan.args.indexOf('-protocol_whitelist') + 1], 'file')
  assert.ok(plan.args.includes('-y'))
  assert.ok(plan.args.includes('-nostdin'))
  // 注入项必须排在模型给的参数之前，否则会被 -i 吞掉
  assert.ok(plan.args.indexOf('-protocol_whitelist') < plan.args.indexOf('-i'))
})

test('run 拒绝网址输入与改写协议白名单', () => {
  assert.throws(() => buildArgs('run', { args: ['-i', 'https://a.com/v.mp4', 'o.mp4'] }), /必须是本地文件/)
  assert.throws(() => buildArgs('run', { args: ['-i', 'rtmp://a.com/live', 'o.mp4'] }), /必须是本地文件/)
  assert.throws(() => buildArgs('run', { args: ['-protocol_whitelist', 'http,file', '-i', 'a.mp4', 'o.mp4'] }), /不允许修改协议白名单/)
  assert.throws(() => buildArgs('run', { args: [] }), /参数数组/)
  assert.throws(() => buildArgs('run', { args: ['-i', 'a\0b.mp4', 'o.mp4'] }), /非法字符/)
})

test('run 允许 file: 前缀与普通本地路径', () => {
  assert.doesNotThrow(() => buildArgs('run', { args: ['-i', 'file:/in.mp4', 'out.mp4'] }))
  assert.doesNotThrow(() => buildArgs('run', { args: ['-i', 'in.m4s', '-c', 'copy', 'out.mp4'] }))
})
