// node --import jiti/register --test tests/background.test.ts
import { strict as assert } from 'node:assert'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createHost } from '../src/main/codemode.ts'
import { Policy } from '../src/main/permissions.ts'
import { Workspaces } from '../src/main/workspace.ts'
import type { BackgroundTask, ChatRequest } from '../src/shared/types.ts'

const owner = { profile: 'p_demo', sessionId: 'session-1234' }
const node = '"' + process.execPath + '"'
async function until(ready: () => boolean) {
  for (let i = 0; i < 150; i++) {
    if (ready()) return
    await delay(20)
  }
  assert.fail('等待进程状态更新超时')
}

async function fixture(t: import('node:test').TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'cz-background-'))
  const workspaces = new Workspaces(directory)
  const workspace = await workspaces.session(owner.sessionId)
  const tasks = workspaces.background
  const policy = new Policy(directory)
  t.after(async () => {
    await tasks.clear()
    await rm(directory, { recursive: true, force: true })
  })
  function turn() {
    const request = { ...owner, workspace, id: crypto.randomUUID() } as ChatRequest
    return createHost(request, workspaces, policy, () => {}, null!)
  }
  return { tasks, turn, workspace, policy }
}

test('后台命令跨轮运行，按会话查看输出并停止整个进程树', async t => {
  const { tasks, workspace, turn } = await fixture(t)
  const controller = new AbortController()
  const events: string[] = []
  tasks.changed = id => events.push(id)
  await writeFile(join(workspace, 'worker.cjs'), `
    const {spawn} = require('node:child_process')
    const child = spawn(process.execPath, ['-e', 'console.log(process.pid);setTimeout(()=>{},15000)'], {stdio: 'inherit'})
  `)
  const started = await turn().call('bash', { command: node + ' worker.cjs', run_in_background: true }, controller.signal) as BackgroundTask
  controller.abort()
  assert.equal(started.status, 'running')
  const { id } = started
  await until(() => /\d+/.test(tasks.read(owner, id).output))
  const next = turn()
  const signal = AbortSignal.timeout(6000)
  assert.deepEqual(await next.call('background', { action: 'list' }, signal), [started])
  const output = await next.call('background', { action: 'output', id }, signal) as { output: string }
  const pid = Number(output.output.trim())
  assert.ok(Number.isSafeInteger(pid) && pid > 1)
  process.kill(pid, 0)
  assert.throws(() => tasks.read({ ...owner, sessionId: 'other' }, id))
  await assert.rejects(tasks.stop({ ...owner, profile: 'other' }, id))
  assert.throws(() => tasks.dismiss(owner, id))
  await next.call('background', { action: 'stop', id }, signal)
  assert.equal(tasks.read(owner, id).status, 'stopped')
  await until(() => {
    try { process.kill(pid, 0); return false }
    catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH' }
  })
  assert.deepEqual(events, [owner.sessionId, owner.sessionId])
  tasks.dismiss(owner, id)
  assert.deepEqual(tasks.list(owner), [])
})

test('短任务保留退出码和输出末尾，前台命令仍等待完成', async t => {
  const { turn, tasks } = await fixture(t)
  const signal = AbortSignal.timeout(5000)
  const host = turn()
  const failed = await host.call('bash', { command: node + ' -e "console.error(123);process.exitCode=3"', run_in_background: true }, signal) as BackgroundTask
  await until(() => tasks.read(owner, failed.id).status === 'failed')
  assert.equal(tasks.read(owner, failed.id).exitCode, 3)
  assert.match(tasks.read(owner, failed.id).output, /123/)
  const done = await host.call('bash', { command: node + ' -e "console.log(\'a\'.repeat(9000)+\'end\')"', run_in_background: true }, signal) as BackgroundTask
  await until(() => tasks.read(owner, done.id).status === 'done')
  const log = tasks.read(owner, done.id)
  assert.equal(log.truncated, true)
  assert.equal(log.output.length, 8000)
  assert.match(log.output, /end\s*$/)
  assert.deepEqual(await host.call('bash', { command: node + ' -e "process.stdout.write(\'ok\')"' }, signal), { ok: true, stdout: 'ok', stderr: '' })
})

test('后台命令沿用主任务权限和删除限制，限制并发并清理会话', async t => {
  const { turn, tasks, policy } = await fixture(t)
  const signal = AbortSignal.timeout(6000)
  const host = turn()
  const args = { command: node + ' -e "setTimeout(()=>{},15000)"', run_in_background: true }
  await assert.rejects(host.call('bash', { ...args, command: 'rm a' }, signal), /请用 rm/)
  await assert.rejects(host.call('bash', args, signal, 'child'), /子任务/)
  await assert.rejects(host.call('background', { action: 'list' }, signal, 'child'), /子任务/)
  policy.settings.files = false
  await assert.rejects(host.call('bash', args, signal), /禁用/)
  policy.settings.files = true
  for (let i = 0; i < 4; i++) await host.call('bash', args, signal)
  await assert.rejects(host.call('bash', args, signal), /4 个/)
  await tasks.clear({ profile: 'other' })
  assert.equal(tasks.list(owner).length, 4)
  await tasks.clear({ sessionId: owner.sessionId })
  assert.equal(tasks.list(owner).length, 0)
})
