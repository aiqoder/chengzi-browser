// node --experimental-strip-types --test tests/codemode-media.test.ts
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { buildArgs, mediaSpecFrom } from '../src/main/ffmpeg-args.ts'

test('选项进入 ffmpeg 参数，timeoutMs 不会被当成滤镜', () => {
  const spec = mediaSpecFrom({
    command: 'convert', input: 'in.mp4', output: 'out.mp4',
    options: { size: '720p', timeoutMs: 90000 }
  })
  assert.equal(spec.input, 'in.mp4')
  assert.equal(spec.output, 'out.mp4')
  assert.deepEqual(spec.options, { size: '720p' })
  const plan = buildArgs('convert', spec)
  assert.ok(plan.args.some(arg => arg.startsWith('scale=1280:720')))
})

test('probe 只有输入', () => {
  assert.deepEqual(mediaSpecFrom({ command: 'probe', input: 'a.mp4' }), { input: 'a.mp4', options: {} })
})

test('run 原样保留参数数组', () => {
  const spec = mediaSpecFrom({ command: 'run', args: ['-i', 'v.m4s', '-c', 'copy', 'out.mp4'] })
  assert.deepEqual(spec, { args: ['-i', 'v.m4s', '-c', 'copy', 'out.mp4'], options: {} })
  const plan = buildArgs('run', spec)
  assert.ok(plan.args.includes('-protocol_whitelist'))
  assert.equal(plan.args.at(-1), 'out.mp4')
})

test('compose 含 % 时当作帧模板', () => {
  const spec = mediaSpecFrom({ command: 'compose', pattern: 'frames/%04d.jpg', output: 'out.mp4' })
  assert.equal(spec.pattern, 'frames/%04d.jpg')
  assert.equal(spec.input, undefined)
  assert.equal(spec.output, 'out.mp4')
})

test('merge 与 concat 各走自己的字段', () => {
  assert.deepEqual(mediaSpecFrom({
    command: 'merge', input: 'v.m4s', audio: 'a.m4s', output: 'out.mp4'
  }), { input: 'v.m4s', audio: 'a.m4s', output: 'out.mp4', options: {} })
  assert.deepEqual(mediaSpecFrom({
    command: 'concat', output: 'out.mp4', inputs: ['a.mp4', 'b.mp4']
  }), { output: 'out.mp4', inputs: ['a.mp4', 'b.mp4'], options: {} })
})
