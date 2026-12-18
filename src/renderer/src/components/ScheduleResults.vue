<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronDown, MessageCircle } from 'lucide-vue-next'
import type { ScheduledTask, TimelineStep } from '../../../shared/types'
import { navigate } from '@/stores/browser'
import { chats } from '@/stores/conversations'
import ChatFiles from './ChatFiles.vue'
import AnswerBody from './AnswerBody.vue'

const props = defineProps<{ tasks: ScheduledTask[]; filter: string }>()
const emit = defineEmits<{ result: [id: string] }>()
const expanded = ref('')
const statuses = { running: '运行中', failed: '失败', done: '已完成' }
interface Result {
  id: string
  title: string
  started: number
  status: keyof typeof statuses
  chatId?: string
  workspace?: string
  steps?: TimelineStep[]
  text?: string
  error?: string
}
const results = computed(() => {
  const rows: Result[] = []
  for (const chat of chats.value) {
    if (!chat.schedule || (props.filter && chat.schedule.id !== props.filter)) continue
    // A follow-up question in the same conversation isn't part of the scheduled run.
    const turn = chat.turns[0]
    if (!turn) continue
    rows.push({ id: chat.id, title: chat.schedule.title, chatId: chat.id, started: turn.started,
      workspace: turn.workspace, steps: turn.steps,
      status: turn.error ? 'failed' : 'done', error: turn.error, text: turn.text })
  }
  for (const task of props.tasks) {
    const last = task.last
    if (!last || last.chatId || (props.filter && task.id !== props.filter)) continue
    rows.push({ id: task.id, title: task.title, started: last.started, status: last.status, error: last.error })
  }
  return rows.sort((a, b) => b.started - a.started)
})
function preview(text: string) {
  return text.slice(0, 220).replace(/^#{1,6}\s+/, '').replace(/[*_`]+/g, '').split('\n')[0]
}
const format = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', hour12: false })
function openLink(e: MouseEvent) {
  const link = (e.target as Element).closest('a')
  if (!link) return
  e.preventDefault()
  navigate(link.href, true, false)
}
</script>

<template>
  <section aria-label="执行结果">
    <h2>执行结果</h2>
    <p v-if="!results.length" class="muted empty">暂无执行记录</p>
    <article v-for="row in results" :key="row.id">
      <button class="result" :disabled="row.status === 'running'" :aria-expanded="expanded === row.id" @click="expanded = expanded === row.id ? '' : row.id">
        <span class="row">
          <span class="status" :class="row.status">{{ statuses[row.status] }}</span>
          <strong v-if="!filter" class="clip">{{ row.title }}</strong>
          <span v-if="!filter" class="spacer" />
          <time>{{ format.format(row.started) }}</time>
          <span v-if="filter" class="spacer" />
          <ChevronDown v-if="row.status !== 'running'" />
        </span>
        <span v-if="expanded !== row.id && (row.error || row.text)" class="clip preview">{{ row.error || preview(row.text || '') }}</span>
      </button>
      <div v-if="expanded === row.id" class="body">
        <ChatFiles v-if="row.steps" :steps="row.steps" :workspace="row.workspace" />
        <AnswerBody v-if="row.text" :workspace="row.workspace" :text="row.text" :running="false" @click="openLink" />
        <p v-if="row.error" class="failure">{{ row.error }}</p>
        <button v-if="row.chatId" class="row chat" @click="emit('result', row.chatId)"><MessageCircle />查看对话</button>
      </div>
    </article>
  </section>
</template>

<style scoped>
h2 { margin:0; padding:22px 0 14px; font-size:16px }
.empty { margin:28px auto; text-align:center; font-size:14px }
article { border-bottom:1px solid var(--line) }
.result { width:100%; text-align:left; padding:16px 0 }
.result:disabled { opacity:1 }
.result .row { gap:7px }
time { flex:none; color:var(--muted); font-size:12px; font-variant-numeric:tabular-nums }
.status { font-size:12px; color:var(--accent); flex:none }
.done { color:var(--ec-success) }
.failed { color:var(--danger) }
.preview { display:block; color:var(--secondary); font-size:13px; margin-top:9px; line-height:1.7 }
.result svg { color:var(--muted) }
.result[aria-expanded=true] svg { transform:rotate(180deg) }
.result:hover svg,.chat { color:var(--accent) }
.body { user-select:text; padding:0 0 18px }
.body :deep(.answer-body) { color:var(--secondary); font-size:14px; line-height:1.8 }
.chat { margin-top:14px; font-size:13px }
.chat svg { width:15px }
</style>
