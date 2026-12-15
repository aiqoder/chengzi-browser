import { computed, ref, toRaw, watch } from 'vue'
import { DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_OUTPUT } from '../../../shared/context-window'
import type { Chat, SessionOptions, Turn } from '../../../shared/types'
import { api, cleanError, model, state, toast } from './browser'

export const chats = ref<Chat[]>([])
export const service = computed(() => model.value ? JSON.stringify([
  model.value.provider, model.value.endpoint, model.value.model, model.value.id
]) : '')
export function defaults(): SessionOptions {
  return {
    workspace: null, thinking: 'off',
    contextWindow: model.value?.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
    maxOutput: model.value?.maxOutput ?? DEFAULT_MAX_OUTPUT
  }
}

const timers = new Map<string, number>()
function flush(chat: Chat) {
  clearTimeout(timers.get(chat.id))
  timers.delete(chat.id)
  if (!chats.value.includes(chat) || chat.profile.startsWith('private_')) return
  void api.saveSession(toRaw(chat)).catch(error => toast(cleanError(error)))
}
export function persist(chat: Chat, immediate = false) {
  if (chat.profile.startsWith('private_')) return
  if (immediate) flush(chat)
  else if (!timers.has(chat.id)) timers.set(chat.id, window.setTimeout(() => flush(chat), 400))
}
export function forget(chat: Chat) {
  clearTimeout(timers.get(chat.id))
  timers.delete(chat.id)
  chats.value = chats.value.filter(item => item.id !== chat.id)
  if (!chat.profile.startsWith('private_')) void api.deleteSession(chat.id).catch(error => toast(cleanError(error)))
}
window.addEventListener('pagehide', () => {
  for (const chat of chats.value) if (timers.has(chat.id)) flush(chat)
})

// Preserve existing localStorage sessions. Keep the old copy until *all*
// files have been acknowledged, and never overwrite newer files on retry.
async function restore() {
  // Restored settings, turns and steps must remain editable in the renderer.
  const stored = structuredClone(await api.sessions())
  const legacy = localStorage.getItem('chats')
  const received = new Set(chats.value.map(c => c.id))
  chats.value.push(...stored.filter(item => !received.has(item.id)))
  if (!legacy) return
  const records: Chat[] = JSON.parse(legacy)
  const current = await api.settings()
  const previous = current && [current.provider, current.endpoint, current.model]
  for (const old of records) {
    if (stored.some(c => c.id === old.id) || old.profile.startsWith('private_')) continue
    const migrated: Chat = {
      ...old, settings: defaults(), updated: 0,
      service: previous && JSON.stringify(previous) === old.service ? JSON.stringify([...previous, current.id]) : old.service,
      turns: old.turns.map((turn: Turn) => ({
        ...turn, started: 0, duration: 0, skills: [],
        steps: turn.steps.map(title => ({
          id: crypto.randomUUID(), title: String(title), args: '', status: 'done', started: 0
        }))
      }))
    }
    await api.saveSession(migrated)
    chats.value.push(migrated)
  }
  localStorage.removeItem('chats')
}
api.onScheduledChat(chat => {
  if (!chats.value.some(c => c.id === chat.id)) chats.value.unshift(structuredClone(chat))
})
void restore().catch(() => toast('部分历史对话未能载入，原始记录已保留'))
watch(() => state.value.profiles.map(p => p.id).join(','), (ids, previous) => {
  if (!previous || !ids) return
  const live = new Set(ids.split(','))
  for (const chat of chats.value) {
    if (live.has(chat.profile)) continue
    clearTimeout(timers.get(chat.id))
    timers.delete(chat.id)
  }
  chats.value = chats.value.filter(c => live.has(c.profile))
})
