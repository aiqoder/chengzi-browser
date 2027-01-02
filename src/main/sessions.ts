import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { DEFAULT_MAX_OUTPUT } from '../shared/context-window'
import type { Chat, ScheduledTask } from '../shared/types'

const uuid = z.string().uuid()

// One writer and one atomic replacement per conversation. A corrupt file must
// never prevent other sessions from being opened, or be overwritten on load.
export class Sessions {
  // Ignore late saves from a pending turn or a renderer debounce after deletion.
  private readonly removed = new Set<string>()
  private readonly dir: string
  constructor(directory: string) {
    this.dir = join(directory, 'sessions')
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    if (!lstatSync(this.dir).isDirectory()) throw new Error('会话目录不可用')
  }

  list() {
    const chats: Chat[] = []
    for (const file of readdirSync(this.dir)) {
      if (!file.endsWith('.json') || !uuid.safeParse(file.slice(0, -5)).success) continue
      try {
        const chat: Chat & { profile?: string } = JSON.parse(readFileSync(join(this.dir, file), 'utf8'))
        if (`${chat.id}.json` !== file || !chat.settings || !Array.isArray(chat.turns) ||
            (chat.profile !== undefined && !/^p_[a-z0-9_]+$/.test(chat.profile))) continue
        delete chat.profile
        if ('mode' in chat.settings) delete chat.settings.mode
        // 旧会话没有最大输出设置时补上当前默认上限。
        if (!Number.isInteger(chat.settings.maxOutput)) chat.settings.maxOutput = DEFAULT_MAX_OUTPUT
        for (const turn of chat.turns) {
          if (turn.duration === undefined) {
            turn.duration = Math.max(0, chat.updated - turn.started)
            turn.error = '上次运行被中断，请核对操作结果后重试。'
          }
          for (const step of turn.steps) {
            if (step.status === 'running') step.status = 'cancelled'
          }
        }
        chats.push(chat)
      } catch { console.warn('有一条本地对话无法读取') }
    }
    return chats.sort((a, b) => b.updated - a.updated)
  }

  save(chat: Chat) {
    if (this.removed.has(chat.id)) return
    const path = join(this.dir, `${uuid.parse(chat.id)}.json`)
    const data = JSON.stringify(chat)
    if (data.length > 16_000_000) throw new Error('会话过长，请新建会话')
    rmSync(`${path}.tmp`, { force: true })
    writeFileSync(`${path}.tmp`, data, { mode: 0o600, flag: 'wx' })
    renameSync(`${path}.tmp`, path)
  }

  removeScheduled(task: ScheduledTask, onRemoved: (id: string) => void) {
    for (const chat of this.list()) {
      // Older conversations only have a reliable link via the last run.
      if (chat.schedule ? chat.schedule.id !== task.id : chat.id !== task.last?.chatId) continue
      this.remove(chat.id)
      onRemoved(chat.id)
    }
  }

  remove(id: string) {
    rmSync(join(this.dir, `${uuid.parse(id)}.json`), { force: true })
    rmSync(join(this.dir, `${id}.json.tmp`), { force: true })
    this.removed.add(id)
  }

  clear() {
    for (const file of readdirSync(this.dir)) {
      const id = file.replace(/\.json(?:\.tmp)?$/, '')
      if (id !== file && uuid.safeParse(id).success) this.remove(id)
    }
  }
}
