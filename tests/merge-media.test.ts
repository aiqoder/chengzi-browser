// node --experimental-strip-types --test tests/merge-workspace.test.ts
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { buildArgs, mediaCommands, mediaTitles } from '../src/main/ffmpeg-args.ts'

test('merge 注册为正式的媒体命令，不再是模型自己拼 run', () => {
  assert.ok((mediaCommands as readonly string[]).includes('merge'))
  assert.equal(mediaTitles.merge, '合并音视频')
})

test('merge 默认流拷贝：映射两路输入、不重新编码、一次成型', () => {
  const plan = buildArgs('merge', { input: 'v.m4s', audio: 'a.m4s', output: 'out.mp4' })
  const args = plan.args
  // 两个 -i，先视频后音频
  assert.equal(args.filter(arg => arg === '-i').length, 2)
  assert.ok(args.indexOf('-i') < args.indexOf('v.m4s'))
  assert.ok(args.indexOf('a.m4s') < args.indexOf('out.mp4'))
  // 显式映射，避免 ffmpeg 自动选到错的轨道
  assert.ok(args.includes('-map'))
  assert.ok(args.includes('0:v:0'))
  assert.ok(args.includes('1:a:0'))
  // 流拷贝 + 本地协议白名单 + faststart
  assert.ok(args.includes('copy'))
  assert.equal(args[args.indexOf('-protocol_whitelist') + 1], 'file')
  assert.ok(args.includes('+faststart'))
  assert.equal(args.at(-1), 'out.mp4')
})

test('merge transcode 走 H.264 + AAC，可缩放与限时长', () => {
  const plan = buildArgs('merge', {
    input: 'v.m4s', audio: 'a.m4s', output: 'out.mp4',
    options: { transcode: true, size: '720p', start: 5, duration: 10 }
  })
  const args = plan.args
  assert.ok(args.includes('libx264'))
  assert.ok(args.includes('aac'))
  assert.ok(!args.includes('copy'))
  assert.ok(args.some(arg => arg.startsWith('scale=1280:720')))
  assert.ok(args.includes('5.000'))
  assert.ok(args.includes('10.000'))
})

test('merge 缺参数时给出可读错误', () => {
  assert.throws(() => buildArgs('merge', { input: 'v.m4s', output: 'out.mp4' }), /音频流/)
  assert.throws(() => buildArgs('merge', { input: 'v.m4s', audio: 'a.m4s' }), /输出文件/)
  assert.throws(() => buildArgs('merge', { input: 'v.m4s', audio: 'a.m4s', output: 'out.exe' }), /不支持的输出格式/)
})

test('run 不能再作为音视频合并的默认路径（提示仍拒绝网址）', () => {
  assert.throws(() => buildArgs('run', { args: ['-i', 'https://a.com/v.m4s', 'o.mp4'] }), /必须是本地文件/)
})
