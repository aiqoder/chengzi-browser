// node --import jiti/register --test tests/schedules.test.ts
import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Schedules } from '../src/main/schedules.ts'
import { Sessions } from '../src/main/sessions.ts'
import { sessionOptions } from '../src/shared/context-window.ts'
import type { Chat, ScheduledTask } from '../src/shared/types.ts'

test('删除任务清理历次对话和旧版最近结果，保留普通对话及同名任务', t => {
  const dir = mkdtempSync(join(tmpdir(), 'schedules-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const sessions = new Sessions(dir)
  function save(id?: string): Chat {
    const chat: Chat = {
      id: randomUUID(), service: '', name: '', turns: [], updated: 0, settings: sessionOptions(),
      schedule: id ? { id, title: '日报' } : undefined
    }
    sessions.save(chat)
    return chat
  }
  const task: ScheduledTask = {
    id: randomUUID(), title: '日报', prompt: '生成日报', frequency: 'daily', time: '08:00',
    enabled: false, next: null, last: { started: 1, status: 'done', chatId: save().id }
  }
  const other = { ...task, id: randomUUID(), last: undefined }
  writeFileSync(join(dir, 'schedules.json'), JSON.stringify([task, other]))
  const first = save(task.id)
  const second = save(task.id)
  const keep = [save(other.id).id, save().id]
  const removed: string[] = []
  const load = () => new Schedules(dir, () => {}, async () => assert.fail(),
    item => sessions.removeScheduled(item, id => removed.push(id)))
  const schedules = load()
  schedules.change({ action: 'update', id: task.id, title: '已改名' })
  assert.deepEqual(removed, [])
  schedules.change({ action: 'delete', id: task.id })
  assert.deepEqual(removed.sort(), [first.id, second.id, task.last!.chatId!].sort())
  sessions.save(first)
  assert.deepEqual(new Sessions(dir).list().map(c => c.id).sort(), keep.sort())
  assert.deepEqual(load().list().map(item => item.id), [other.id])
})
