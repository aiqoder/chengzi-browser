import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { ScheduledTask, TaskSpec } from '../shared/types'
import { atomicWrite, persistentId } from './browser-profiles'

export const scheduleHelp = `管理本账号空间的定时任务。action 为 list、create、update、pause 或 resume。编辑前先 list 查 id，update 只传要改的字段。create 必填 title、prompt 和 frequency。prompt 是每次独立执行的具体指令，写全网址和必要上下文，不引用当前页或对话。按用户本地时间：once 需 date (YYYY-MM-DD) 和 time (HH:mm)，daily 需 time，weekly 需 time 和 days (周一到周日为 1 到 7，工作日为 [1,2,3,4,5])，interval 需 minutes (正整数)。`
const fields = z.object({
  title: z.string().trim().min(1).max(100),
  prompt: z.string().trim().min(1).max(12000),
  frequency: z.enum(['once', 'daily', 'weekly', 'interval']),
  date: z.iso.date().optional(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  days: z.array(z.number().int().min(1).max(7)).min(1).max(7).optional(),
  minutes: z.number().int().min(1).max(525600).optional()
})
export const scheduleInput = fields.partial().extend({
  action: z.enum(['list', 'create', 'update', 'pause', 'resume']),
  id: z.string().uuid().optional()
})
const change = scheduleInput.extend({ action: z.enum(['create', 'update', 'pause', 'resume', 'delete']) })
const record = fields.extend({
  id: z.string().uuid(), profile: z.string().regex(persistentId),
  enabled: z.boolean(), next: z.number().int().nullable(),
  last: z.object({
    started: z.number().int(), status: z.enum(['running', 'done', 'failed']),
    error: z.string().optional(), chatId: z.string().uuid().optional(), runId: z.string().uuid().optional()
  }).optional()
})

function normalize(input: unknown): TaskSpec {
  const parsed = fields.safeParse(input)
  if (!parsed.success) throw new Error('请填写任务名称、执行指令和有效的执行周期与时间')
  const { title, prompt, frequency, minutes, date, time, days } = parsed.data
  const base = { title, prompt, frequency }
  if (frequency === 'interval') {
    if (!minutes) throw new Error('请填写间隔分钟数')
    return { ...base, minutes }
  }
  if (!time) throw new Error('请填写本地时间 HH:mm')
  if (frequency === 'once') {
    if (!date) throw new Error('请选择执行日期')
    return { ...base, time, date }
  }
  if (frequency === 'weekly') {
    if (!days) throw new Error('请至少选择一个星期几')
    return { ...base, time, days: [...new Set(days)].sort() }
  }
  return { ...base, time }
}

function nextRun(task: TaskSpec, now: number): number {
  if (task.frequency === 'once') return new Date(`${task.date}T${task.time}:00`).getTime()
  if (task.frequency === 'interval') return now + task.minutes! * 60000
  const [hour, minute] = task.time!.split(':').map(Number)
  const day = new Date(now)
  for (let offset = 0; offset <= 7; offset++) {
    const candidate = new Date(day.getFullYear(), day.getMonth(), day.getDate() + offset, hour, minute)
    if (candidate.getTime() > now && (task.frequency === 'daily' || task.days!.includes(candidate.getDay() || 7))) {
      return candidate.getTime()
    }
  }
  throw new Error('无法计算下次执行时间')
}

type RunResult = { chatId: string; error?: string }
export class Schedules {
  private file: string
  private tasks: ScheduledTask[] = []
  private timer?: NodeJS.Timeout
  private unavailable = false
  private busy = false

  constructor(directory: string, private changed: (profile: string, completed?: string) => void,
    private run: (task: ScheduledTask, runId: string) => Promise<RunResult>) {
    this.file = join(directory, 'schedules.json')
    try {
      const tasks = z.array(record).parse(JSON.parse(readFileSync(this.file, 'utf8')))
      for (const task of tasks) {
        normalize(task)
        if (task.last?.status === 'running') {
          delete task.last.runId
          task.last.status = 'failed'
          task.last.error = '上次执行被中断，请核对结果'
        }
      }
      this.tasks = tasks
    } catch (error) {
      this.unavailable = (error as NodeJS.ErrnoException).code !== 'ENOENT'
    }
  }

  start(available: () => boolean = () => true) {
    this.timer = setInterval(() => {
      if (available()) void this.tick().catch(() => console.warn('无法保存定时任务状态'))
    }, 1000)
  }

  stop() {
    clearInterval(this.timer)
    this.timer = undefined
  }

  list(profile: string) {
    if (this.unavailable) throw new Error('定时任务文件无法读取，原文件已保留')
    if (!persistentId.test(profile)) throw new Error('隐私空间不支持定时任务')
    return this.tasks.filter(t => t.profile === profile)
  }

  private commit(profile: string, tasks: ScheduledTask[], completed?: string) {
    atomicWrite(this.file, tasks)
    this.tasks = tasks
    this.changed(profile, completed)
  }

  removeProfile(profile: string) {
    if (this.tasks.some(t => t.profile === profile)) this.commit(profile, this.tasks.filter(t => t.profile !== profile))
  }

  change(profile: string, input: unknown): ScheduledTask | undefined {
    const tasks = this.list(profile)
    const parsed = change.safeParse(input)
    if (!parsed.success) throw new Error('时间、周期或任务参数无效，请检查格式')
    const { action, id, ...patch } = parsed.data
    const old = action === 'create' ? undefined : tasks.find(t => t.id === id)
    if (action !== 'create' && !old) throw new Error('未找到定时任务，请刷新列表')
    if (action === 'delete') {
      this.commit(profile, this.tasks.filter(t => t !== old))
      return
    }
    const spec = normalize(action === 'update' ? { ...old, ...patch } : old ?? patch)
    const now = Date.now()
    const reschedule = !old || old.frequency !== spec.frequency || old.time !== spec.time ||
      old.date !== spec.date || old.minutes !== spec.minutes || old.days?.join() !== spec.days?.join()
    // 只改名称或指令时保留倒计时。已执行的单次任务改期后自动重新启用。
    const finished = old?.frequency === 'once' && old.last && nextRun(old, now) <= old.last.started
    let enabled = old?.enabled ?? true
    if (action === 'pause') enabled = false
    if (action === 'resume' || (finished && reschedule)) enabled = true
    let next = enabled ? old?.next ?? null : null
    if (reschedule || (enabled && next === null)) {
      const candidate = nextRun(spec, now)
      if (candidate <= now) throw new Error('请选择未来的执行时间')
      if (enabled) next = candidate
    }
    const task = { ...spec, id: old?.id ?? randomUUID(), profile, enabled, next, last: old?.last }
    this.commit(profile, old ? this.tasks.map(t => t === old ? task : t) : [...this.tasks, task])
    return task
  }

  private async tick() {
    if (this.busy) return
    const now = Date.now()
    const due = this.tasks.filter(t => t.enabled && t.next !== null && t.next <= now)
      .sort((a, b) => a.next! - b.next!)[0]
    if (!due) return
    // 先落盘再执行，避免重启重复提交。离线错过多个周期只补一次。
    const enabled = due.frequency !== 'once'
    const runId = randomUUID()
    const claimed: ScheduledTask = { ...due, enabled, next: enabled ? nextRun(due, now) : null,
      last: { started: now, status: 'running', runId } }
    this.commit(due.profile, this.tasks.map(t => t === due ? claimed : t))
    this.busy = true
    try {
      let result: Partial<RunResult>
      try { result = await this.run(claimed, runId) }
      catch (error) { result = { error: error instanceof Error ? error.message : '任务执行失败' } }
      const current = this.tasks.find(t => t.id === due.id)
      if (!current || !this.timer) return
      const updated: ScheduledTask = { ...current, last: {
        ...result, started: now, status: result.error ? 'failed' : 'done'
      } }
      if (updated.next && updated.next <= Date.now() && updated.frequency !== 'once') {
        updated.next = nextRun(updated, Date.now())
      }
      this.commit(due.profile, this.tasks.map(t => t === current ? updated : t), current.id)
    } finally { this.busy = false }
  }
}
