<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { CalendarClock, ChevronRight, Clock3, ListFilter, LoaderCircle, Pause, Pencil, Play, Plus, Sparkles, Square, Trash2 } from 'lucide-vue-next'
import type { ScheduledTask, TaskChange, TaskSpec } from '../../../shared/types'
import { act, api, cleanError, panel, state, toast } from '@/stores/browser'
import { chats, persist } from '@/stores/conversations'
import ScheduleForm from './ScheduleForm.vue'
import ScheduleResults from './ScheduleResults.vue'
import UiButton from './ui/UiButton.vue'

const props = defineProps<{ profile: string; expanded: boolean }>()
const emit = defineEmits<{ expand: []; compose: [task?: ScheduledTask]; result: [id: string] }>()
const tasks = ref<ScheduledTask[]>([])
const loading = ref(true)
const error = ref('')
const filter = ref('')
const editing = ref(false)
const saving = ref(false)
const selected = computed(() => tasks.value.find(t => t.id === filter.value))
const retained = computed(() => state.value.profiles.find(p => p.taskId && p.taskId === selected.value?.id))
const weekdays = ['一', '二', '三', '四', '五', '六', '日']
function finished(task: ScheduledTask) {
  return task.frequency === 'once' && task.last && new Date(`${task.date}T${task.time}:00`).getTime() <= task.last.started
}
const format = (stamp: number) => new Date(stamp).toLocaleString('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
})
function cycle(t: TaskSpec) {
  if (t.frequency === 'interval') return `每 ${t.minutes} 分钟`
  if (t.frequency === 'once') return `${t.date}  ${t.time}`
  if (t.frequency === 'daily') return `每天  ${t.time}`
  const days = t.days ?? []
  return (days.join() === '1,2,3,4,5' ? '周一至周五' : '每周' + days.map(d => weekdays[d - 1]).join('、')) + '  ' + t.time
}
let version = 0
async function refresh() {
  const request = ++version
  try {
    const data = await api.schedules(props.profile)
    if (request !== version) return
    tasks.value = data.sort((a, b) => (a.next ?? Infinity) - (b.next ?? Infinity))
    if (filter.value && !selected.value) select('')
    error.value = ''
  } catch (e) { if (request === version) error.value = cleanError(e) }
  finally { if (request === version) loading.value = false }
}
void refresh()
onUnmounted(api.onSchedulesChanged(({ profile }) => { if (profile === props.profile) void refresh() }))

// Older sessions only have a reliable task association via the last run's chat ID.
watch([tasks, () => chats.value.length], () => {
  const last = new Map<string, ScheduledTask>()
  for (const task of tasks.value) if (task.last?.chatId) last.set(task.last.chatId, task)
  if (!last.size) return
  for (const chat of chats.value) {
    const task = last.get(chat.id)
    if (task && !chat.schedule && chat.profile === props.profile) {
      chat.schedule = { id: task.id, title: task.title }
      persist(chat, true)
    }
  }
})
function select(id: string, edit = false) {
  filter.value = id
  editing.value = edit
}
defineExpose({ select })
function open(id = '', edit = false) {
  select(id, edit)
  emit('expand')
}
async function change(input: TaskChange) {
  if (saving.value) return
  if (input.action === 'delete' && !window.confirm(`删除定时任务「${selected.value?.title}」？已生成的对话会保留。`)) return
  saving.value = true
  try {
    await api.changeSchedule(props.profile, input)
    editing.value = false
  } catch (e) { toast(cleanError(e)) }
  finally { saving.value = false }
}
</script>

<template>
  <section class="schedules" :class="{ expanded }" aria-label="定时任务">
    <aside>
      <header class="row">
        <strong>定时任务</strong><span class="spacer" />
        <button class="ico" title="新建任务" @click="open('', true)"><Plus /></button>
      </header>
      <div class="tasks">
        <button class="row all" :aria-pressed="expanded && !filter && !editing" @click="open()">
          <ListFilter />{{ expanded ? '全部任务' : '执行结果' }}<span class="spacer" /><ChevronRight v-if="!expanded" />
        </button>
        <p v-if="error" class="failure">{{ error }}</p>
        <p v-else-if="!loading && !tasks.length" class="muted">暂无定时任务</p>
        <button v-for="task in tasks" :key="task.id" class="task" :title="task.title + ' · ' + cycle(task)"
          :aria-pressed="expanded && task.id === filter" @click="open(task.id)">
          <span class="row">
            <LoaderCircle v-if="task.last?.status === 'running'" class="spin" />
            <i v-else :class="{ active: task.enabled, failed: task.last?.status === 'failed' }" />
            <span class="clip">{{ task.title }}</span>
          </span>
          <small class="clip">{{ task.last?.status === 'running' ? '运行中' : !task.enabled ? finished(task) ? '已结束' : '已暂停' : cycle(task) }}</small>
        </button>
      </div>
      <button class="row ai" @click="emit('compose')"><Sparkles />让 AI 新建</button>
    </aside>
    <div v-if="expanded" :key="filter + editing" class="detail">
      <ScheduleForm v-if="editing" :task="selected" :saving="saving" @cancel="editing = false" @save="change" />
      <template v-else>
        <div v-if="selected" class="summary">
          <div class="row">
            <h2 class="clip" :title="selected.title">{{ selected.title }}</h2>
            <span class="spacer" />
            <button v-if="selected.last?.runId" class="ico" title="停止本次执行" @click="api.stop(selected.last.runId)"><Square /></button>
            <button v-if="selected.enabled || !finished(selected)" class="ico" :disabled="saving"
              :title="selected.enabled ? '暂停任务' : '恢复任务'" @click="change({ action: selected.enabled ? 'pause' : 'resume', id: selected.id })">
              <Pause v-if="selected.enabled" /><Play v-else />
            </button>
            <button class="ico" title="编辑任务" @click="editing = true"><Pencil /></button>
            <button class="ico" title="删除任务" :disabled="saving || selected.last?.status === 'running'"
              @click="change({ action: 'delete', id: selected.id })"><Trash2 /></button>
          </div>
          <p>{{ selected.prompt }}</p>
          <div class="row info">
            <Clock3 />{{ cycle(selected) }}
            <span v-if="selected.next"> · 下次执行 {{ format(selected.next) }}</span>
            <span class="spacer" />
            <UiButton size="tiny" quaternary @click="emit('compose', selected)"><Sparkles />让 AI 修改</UiButton>
          </div>
          <button v-if="retained" class="takeover" @click="panel = ''; act({ type: 'switch-profile', id: retained.id })">进入保留的任务空间 ↗</button>
        </div>
        <ScheduleResults :profile="profile" :tasks="tasks" :filter="filter" @result="emit('result', $event)" />
        <div v-if="!loading && !tasks.length && !error" class="empty">
          <CalendarClock />
          <UiButton type="primary" size="small" @click="open('', true)"><Plus />新建任务</UiButton>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.schedules { min-width:0; display:grid; grid-template-rows:minmax(0,1fr); grid-template-columns:minmax(0,1fr) }
.expanded { grid-template-columns:clamp(220px,23vw,340px) minmax(0,1fr) }
aside { display:flex; flex-direction:column; background:var(--paper); border-left:1px solid var(--line) }
.expanded aside { border-left:none; border-right:1px solid var(--line) }
header { flex:none; height:56px; padding:0 12px 0 16px }
header button,.ai,.takeover { color:var(--accent) }
.tasks { flex:1; overflow:auto; padding:0 9px 12px }
.tasks button,.ai { text-align:left; font-size:13px; padding:10px; border-radius:9px; color:var(--secondary) }
.tasks button { width:100%; margin-bottom:3px }
.tasks button:hover,.ai:hover { background:var(--hover) }
.tasks [aria-pressed=true] { color:var(--accent); background:var(--tint); font-weight:550 }
.tasks .all { height:34px; margin-bottom:10px; background:var(--soft) }
.tasks svg { width:15px; height:15px }
.tasks p { text-align:center; margin:24px 0; overflow-wrap:anywhere }
.task i { flex:none; width:7px; height:7px; background:var(--muted); border-radius:50% }
.task .active { background:var(--ec-success) }
.task .failed { background:var(--danger) }
.task small { display:block; padding-left:14px; margin-top:3px; font-size:12px; font-weight:400 }
.ai { margin:10px; color:var(--accent); justify-content:center }
.detail { overflow:auto; padding:0 max(32px,calc((100% - 840px)/2)) 32px; overflow-wrap:anywhere }
.summary { padding:20px 0 18px; border-bottom:1px solid var(--line) }
.summary h2 { font-size:18px; margin:0 }
.summary p { line-height:1.75; user-select:text; white-space:pre-wrap; max-height:7em; overflow:auto; color:var(--secondary) }
.info { color:var(--muted); font-size:12px; flex-wrap:wrap }
.info svg { width:14px }
.takeover { margin-top:12px; font-size:13px }
.empty { display:grid; justify-items:center; gap:18px; margin-top:24px }
.empty svg { color:var(--muted); width:36px; height:36px }
</style>
