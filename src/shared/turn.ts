import type { ChatEvent, Turn } from './types'

/** 聊天和定时执行使用同一份可回看的对话记录。 */
export function applyEvent(turn: Turn, event: ChatEvent) {
  if (event.type === 'end') {
    turn.duration = Date.now() - turn.started
    for (const step of turn.steps) if (step.status === 'running') step.status = 'cancelled'
  }
  if (event.type === 'timeline') {
    const existing = turn.steps.find(s => s.id === event.step.id)
    if (existing) Object.assign(existing, event.step)
    else turn.steps.push({ ...event.step })
  }
  if (event.type === 'plan') turn.plan = event.todos
  if (event.type === 'usage') turn.tokens = event.tokens
  if (event.type === 'text') turn.text += event.value
  if (event.type === 'error') turn.error = event.value
  if (event.type === 'step') turn.steps.push({ id: crypto.randomUUID(), title: event.value, args: '', status: 'done', started: Date.now(), duration: 0 })
  if (event.type === 'proposal') turn.action = event.action
}
