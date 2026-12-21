import type { ChatEvent, Turn } from './types'

// 不持久化流式计时状态。每次工具调用后的模型响应独立计速。
const streams = new WeakMap<Turn, { start: number; estimate: number }>()

export function turnPrompt(turn: Turn) {
  return [turn.prompt, ...(turn.steering ?? []).map(item => item.prompt)].join('\n\n')
}

/** 聊天和定时执行使用同一份可回看的对话记录。 */
export function applyEvent(turn: Turn, event: ChatEvent) {
  if (event.type === 'steering') {
    // 复制回答和后续历史仍使用整段正文，保留插话前后的段落边界。
    if (turn.text && !turn.text.endsWith('\n\n')) turn.text += '\n\n'
    turn.action = undefined
    turn.steering ??= []
    turn.steering.push({ prompt: event.prompt, offset: turn.text.length })
  }
  if (event.type === 'workspace') turn.workspace = event.value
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
  if (event.type === 'usage') {
    turn.tokens = event.tokens
    turn.outputLimit = event.outputLimit
    turn.outputTokens = event.outputTokens
    const stream = streams.get(turn)
    streams.delete(turn)
    if (event.rate && Number.isFinite(event.rate) && event.rate > 0) {
      turn.tokenRate = event.rate
      turn.estimatedRate = false
    } else if (stream && stream.estimate > 0) {
      const elapsed = Date.now() - (turn.steps.at(-1) ? stream.start : turn.started)
      if (elapsed > 0) {
        turn.tokenRate = stream.estimate * 1000 / elapsed
        turn.estimatedRate = true
      }
    }
  }
  if (event.type === 'text') {
    turn.text += event.value
    const now = Date.now()
    const stream = streams.get(turn) ?? { start: now, estimate: 0 }
    streams.set(turn, stream)
    for (const char of event.value) stream.estimate += char.charCodeAt(0) < 128 ? 0.25 : 1
    if (now - stream.start >= 300) {
      turn.tokenRate = stream.estimate * 1000 / (now - stream.start)
      turn.estimatedRate = true
    }
  }
  if (event.type === 'error') turn.error = event.value
  if (event.type === 'step') turn.steps.push({ id: crypto.randomUUID(), title: event.value, args: '', status: 'done', started: Date.now(), duration: 0 })
  if (event.type === 'proposal') turn.action = event.action
}
