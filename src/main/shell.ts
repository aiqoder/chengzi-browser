import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { BackgroundTask, ChatRequest } from '../shared/types'

type Owner = Pick<ChatRequest, 'profile' | 'sessionId'>
const windows = process.platform === 'win32'
const system32 = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
export const shellName = windows ? 'cmd.exe' : existsSync('/bin/bash') ? 'bash' : 'sh'
const executable = windows ? join(system32, shellName) : join('/bin', shellName)

function shellEnvironment() {
  const env: Record<string, string> = {}
  const keep = ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL', 'LC_CTYPE', 'USER', 'LOGNAME', 'SHELL', 'TERM']
  if (windows) keep.push('SYSTEMROOT', 'WINDIR', 'PATHEXT', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'COMSPEC')
  for (const key of keep) {
    const value = process.env[key]
    if (value) env[key] = value
  }
  return env
}

function launch(command: string, cwd: string, capture: (stream: 'stdout' | 'stderr', text: string) => void) {
  const args = windows ? ['/d', '/s', '/c', '"' + command + '"']
    : shellName === 'bash' ? ['--noprofile', '--norc', '-c', command] : ['-c', command]
  const child = spawn(executable, args, {
    cwd, env: shellEnvironment(), detached: !windows, windowsVerbatimArguments: windows,
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
  })
  for (const key of ['stdout', 'stderr'] as const) {
    child[key].setEncoding('utf8').on('data', (text: string) => capture(key, text))
  }
  const started = new Promise<void>((resolve, reject) => {
    child.once('spawn', resolve)
    child.on('error', error => reject(new Error(`无法启动 ${shellName}：${error.message}`)))
  })
  const closed = new Promise<number | null>(resolve => child.once('close', resolve))
  return { child, started, closed }
}

// Only use a PID obtained from our own child handle. A shell can have npm, node, etc. below it.
async function terminate(child: ChildProcess) {
  if (!child.pid) return
  if (windows) {
    if (child.exitCode !== null || child.signalCode !== null) return
    try {
      await promisify(execFile)(join(system32, 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
        { windowsHide: true, timeout: 5000 })
    } catch {
      if (child.exitCode === null && child.signalCode === null) throw new Error('无法停止命令进程树')
    }
  } else {
    try { process.kill(-child.pid, 'SIGKILL') }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw new Error('无法停止命令进程组')
    }
  }
}

// A grandchild that detached itself may still hold a pipe open after the
// managed process tree exits. Never let it block the UI or app shutdown.
async function stopAndWait(run: ReturnType<typeof launch>) {
  await terminate(run.child)
  let timer: NodeJS.Timeout | undefined
  try {
    await Promise.race([run.closed, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('等待命令退出超时，请检查是否有独立运行的子进程')), 3000)
    })])
  } finally {
    clearTimeout(timer)
  }
}

export async function runShell(command: string, cwd: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const output = { stdout: '', stderr: '', truncated: false }
  const run = launch(command, cwd, (key, text) => {
    const next = output[key] + text
    if (next.length > 16_000) output.truncated = true
    output[key] = next.slice(0, 16_000)
  })
  const abort = () => {
    void stopAndWait(run).catch(() => {
      run.child.kill('SIGKILL')
      run.child.stdout.destroy()
      run.child.stderr.destroy()
    })
  }
  signal.addEventListener('abort', abort, { once: true })
  try {
    await run.started
    const code = await run.closed
    signal.throwIfAborted()
    return { ...output, code: code ?? 1 }
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

interface Entry {
  owner: Owner
  task: BackgroundTask
  run?: ReturnType<typeof launch>
  stopping?: Promise<void>
  output: string
  truncated: boolean
}

export class BackgroundTasks {
  private readonly entries = new Map<string, Entry>()
  changed: (sessionId: string) => void = () => {}

  list(owner: Owner) {
    return [...this.entries.values()]
      .filter(entry => entry.owner.profile === owner.profile && entry.owner.sessionId === owner.sessionId)
      .map(entry => ({ ...entry.task })).reverse()
  }

  private find(owner: Owner, id: string) {
    const entry = this.entries.get(id)
    if (!entry || entry.owner.profile !== owner.profile || entry.owner.sessionId !== owner.sessionId) {
      throw new Error('当前对话没有该后台任务')
    }
    return entry
  }

  read(owner: Owner, id: string) {
    const { task, output, truncated } = this.find(owner, id)
    return { ...task, output, truncated }
  }

  async start({ profile, sessionId }: Owner, command: string, cwd: string, signal: AbortSignal) {
    signal.throwIfAborted()
    const owner = { profile, sessionId }
    if (this.list(owner).filter(t => t.status === 'running').length >= 4) throw new Error('每个对话最多同时运行 4 个后台任务')
    const id = randomUUID()
    const task: BackgroundTask = { id, command, cwd, started: Date.now(), status: 'running' }
    const entry: Entry = { owner, task, output: '', truncated: false }
    const run = launch(command, cwd, (_, text) => {
      const next = entry.output + text
      if (next.length > 8000) entry.truncated = true
      entry.output = next.slice(-8000)
    })
    entry.run = run
    this.entries.set(id, entry)
    try {
      await run.started
    } catch (error) {
      this.entries.delete(id)
      throw error
    }
    void run.closed.then(code => {
      entry.run = undefined
      task.exitCode = code
      task.status = entry.stopping ? 'stopped' : code === 0 ? 'done' : 'failed'
      if (!this.entries.has(id)) return
      const finished = this.list(owner).filter(t => t.status !== 'running')
      for (const old of finished.slice(8)) this.entries.delete(old.id)
      this.changed(sessionId)
    })
    // The call deadline only covers startup. A successful task outlives the agent turn.
    if (signal.aborted) {
      await this.stop(owner, id)
      signal.throwIfAborted()
    }
    this.changed(sessionId)
    return { ...task }
  }

  async stop(owner: Owner, id: string) {
    const entry = this.find(owner, id)
    const run = entry.run
    if (run) {
      entry.stopping ??= stopAndWait(run).finally(() => { entry.stopping = undefined })
      await entry.stopping
    }
    return { ...entry.task }
  }

  dismiss(owner: Owner, id: string) {
    if (this.find(owner, id).run) throw new Error('请先停止后台任务')
    this.entries.delete(id)
    this.changed(owner.sessionId)
  }

  async clear(filter: Partial<Owner> = {}) {
    const matches = [...this.entries.values()].filter(({ owner }) =>
      (filter.sessionId === undefined || filter.sessionId === owner.sessionId) &&
      (filter.profile === undefined || filter.profile === owner.profile))
    const results = await Promise.allSettled(matches.map(async ({ owner, task }) => {
      await this.stop(owner, task.id)
      this.entries.delete(task.id)
    }))
    const failed = results.find(result => result.status === 'rejected')
    if (failed) throw failed.reason
  }
}
