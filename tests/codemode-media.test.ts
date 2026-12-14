// node --experimental-strip-types --test tests/codemode-media.test.ts
// 只测 codeRunner 的参数归一化：不启动 QuickJS，也不真的跑 ffmpeg。
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { buildArgs } from '../src/main/ffmpeg-args.ts'

// codeRunner 依赖 QuickJS 沙箱与 electron，无法在纯 Node 里直接跑；
// 这里复刻它对媒体参数的归一化逻辑（与 src/main/codemode.ts 保持一致），
// 确保「末位选项对象不会被当成控制项取走」。
function normalize(args: unknown[]) {
  const params = [...args]
  const last = params.at(-1)
  const control = last && typeof last === 'object' && !Array.isArray(last) ? last as { timeoutMs?: number } : undefined
  // 媒体命令不 pop，只读 timeoutMs
  return { params, control }
}

function mediaSpec(command: string, rest: unknown[]) {
  const list = [...rest]
  const last = list.at(-1)
  const options = last && typeof last === 'object' && !Array.isArray(last)
    ? { ...(list.pop() as Record<string, unknown>) } : {}
  delete options.timeoutMs
  const [first, second] = list
  if (command === 'probe') return { input: String(first ?? ''), options }
  if (command === 'run') {
    const args = (Array.isArray(first) ? first : list).map(item => String(item))
    return { args, options }
  }
  return { input: String(first ?? ''), output: String(second ?? ''), options }
}

test('媒体命令的选项对象不会被当成控制项吞掉', () => {
  const { params, control } = normalize(['convert', 'in.mp4', 'out.mp4', { size: '720p', timeoutMs: 90000 }])
  assert.equal(params.length, 4)
  assert.equal(control?.timeoutMs, 90000)
  const spec = mediaSpec('convert', params.slice(1))
  assert.equal(spec.input, 'in.mp4')
  assert.equal(spec.output, 'out.mp4')
  assert.deepEqual(spec.options, { size: '720p' })
  const plan = buildArgs('convert', spec)
  assert.ok(plan.args.some(arg => arg.startsWith('scale=1280:720')))
})

test('浏览器命令仍按原约定取走末位控制对象', () => {
  const params = ['click', '@e1', { timeoutMs: 5000 }]
  const last = params.at(-1)
  const control = last && typeof last === 'object' && !Array.isArray(last) ? last : undefined
  if (control) params.pop()
  assert.deepEqual(params, ['click', '@e1'])
  assert.equal((control as { timeoutMs: number }).timeoutMs, 5000)
})

test('没有选项时也成立', () => {
  const spec = mediaSpec('probe', ['a.mp4'])
  assert.deepEqual(spec, { input: 'a.mp4', options: {} })
})

test('run 支持数组与平铺两种写法', () => {
  const array = mediaSpec('run', [['-i', 'v.m4s', '-c', 'copy', 'out.mp4']])
  assert.deepEqual(array, { args: ['-i', 'v.m4s', '-c', 'copy', 'out.mp4'], options: {} })
  const flat = mediaSpec('run', ['-i', 'v.m4s', '-c', 'copy', 'out.mp4', { timeoutMs: 120000 }])
  assert.deepEqual(flat, { args: ['-i', 'v.m4s', '-c', 'copy', 'out.mp4'], options: {} })
  const plan = buildArgs('run', flat as { args: string[] })
  assert.ok(plan.args.includes('-protocol_whitelist'))
  assert.equal(plan.args.at(-1), 'out.mp4')
})
