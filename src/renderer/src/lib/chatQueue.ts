import { shallowReactive } from 'vue'
import type { ChatRequest } from '../../../shared/types'

// 原图、技能和目标随消息保存在内存中。历史上下文要等上一轮结束后再构造。
export type Outgoing = Omit<ChatRequest, 'history'>
export type QueuedMessage = Outgoing & { steering?: boolean }

export function canSteer(message: Outgoing) {
  return !message.images?.length && !message.skills.length && !message.selectedElements
}

export function createChatQueue() {
  const queues = shallowReactive(new Map<string, QueuedMessage[]>())
  const list = (id: string) => queues.get(id) ?? []
  function set(id: string, items: QueuedMessage[]) {
    if (items.length) queues.set(id, items)
    else queues.delete(id)
  }
  function remove(id: string, messageId: string) {
    set(id, list(id).filter(item => item.id !== messageId))
  }
  function enqueue(message: Outgoing) {
    set(message.sessionId, [...list(message.sessionId), message])
  }
  function promote(message: Outgoing) {
    const items = list(message.sessionId).filter(item => item.id !== message.id)
    const index = items.findIndex(item => !item.steering)
    items.splice(index < 0 ? items.length : index, 0, { ...message, steering: true })
    set(message.sessionId, items)
  }
  // 只有模型实际收到插话的事件才会移除消息。错过最后一步的插话排在普通消息之前。
  function finish(id: string) {
    set(id, list(id).map(({ steering, ...message }) => message))
  }
  return { list, enqueue, promote, remove, finish, clear: (id: string) => queues.delete(id) }
}
