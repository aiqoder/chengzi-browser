<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'
import { CalendarClock, ChevronLeft, Clock3, LoaderCircle, Pause, Pencil, Play, Plus, Sparkles, Square, Trash2 } from 'lucide-vue-next'
import type { ScheduledTask, TaskChange, TaskSpec } from '../../../shared/types'
import { act, api, cleanError, model, state, toast } from '@/stores/browser'
import { chats } from '@/stores/conversations'
import UiButton from './ui/UiButton.vue'

const props = defineProps<{ profile: string }>()
const emit = defineEmits<{ compose: [task?: ScheduledTask, example?: string]; result: [id: string] }>()
const tasks = ref<ScheduledTask[]>([])
const loading = ref(true)
const error = ref('')
const draft = ref<TaskSpec>()
const editing = ref('')
const saving = ref(false)
const weekdays = ['一', '二', '三', '四', '五', '六', '日']
const example = '每个工作日早上 9 点，整理当天的科技新闻，附上原文链接。'
function finished(task: ScheduledTask) {
  return task.frequency === 'once' && task.last && new Date(`${task.date}T${task.time}:00`).getTime() <= task.last.started
}
const retained = computed(() => new Map(state.value.profiles.filter(p => p.taskId).map(p => [p.taskId, p.id])))
const enabled = computed(() => tasks.value.filter(t => t.enabled).length)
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
async function refresh() {
  try {
    const data = await api.schedules(props.profile)
    tasks.value = data.sort((a, b) => (a.next ?? Infinity) - (b.next ?? Infinity))
    error.value = ''
  } catch (e) { error.value = cleanError(e) }
  finally { loading.value = false }
}
void refresh()
onUnmounted(api.onSchedulesChanged(id => { if (id === props.profile) void refresh() }))

function edit(task?: ScheduledTask) {
  editing.value = task?.id ?? ''
  draft.value = {
    title: task?.title ?? '', prompt: task?.prompt ?? '', frequency: task?.frequency ?? 'daily',
    time: task?.time ?? '09:00', date: task?.date ?? '', minutes: task?.minutes ?? 60,
    days: task?.days ? [...task.days] : [1, 2, 3, 4, 5]
  }
}
async function change(input: TaskChange) {
  if (saving.value) return
  saving.value = true
  try {
    await api.changeSchedule(props.profile, input)
    draft.value = undefined
  } catch (e) { toast(cleanError(e)) }
  finally { saving.value = false }
}
function save() {
  if (!draft.value) return
  const { title, prompt, frequency, minutes, date, time, days } = draft.value
  const spec: TaskSpec = { title, prompt, frequency }
  if (frequency === 'interval') spec.minutes = minutes
  else spec.time = time
  if (frequency === 'once') spec.date = date
  if (frequency === 'weekly') {
    if (!days?.length) return toast('请至少选择一个星期几')
    spec.days = [...days]
  }
  void change(editing.value ? { ...spec, action: 'update', id: editing.value } : { ...spec, action: 'create' })
}
function remove(task: ScheduledTask) {
  if (window.confirm(`删除定时任务「${task.title}」？已生成的对话会保留。`)) void change({ action: 'delete', id: task.id })
}
</script>

<template>
  <section class="schedules">
    <form v-if="draft" class="stack" @submit.prevent="save">
      <div class="row">
        <button type="button" class="ico" title="返回任务列表" @click="draft = undefined"><ChevronLeft /></button>
        <strong>{{ editing ? '编辑任务' : '新建任务' }}</strong>
      </div>
      <label>名称<input v-model.trim="draft.title" class="field" placeholder="例如，早间新闻" maxlength="100" required /></label>
      <label>执行指令<textarea v-model.trim="draft.prompt" class="field" rows="5" maxlength="12000" required
        placeholder="写明每次需要 AI 完成的事，涉及网页时请附上网址。" /></label>
      <label>执行周期
        <select v-model="draft.frequency" class="field">
          <option value="once">仅一次</option><option value="daily">每天</option>
          <option value="weekly">每周</option><option value="interval">固定间隔</option>
        </select>
      </label>
      <label v-if="draft.frequency === 'interval'">间隔（分钟）
        <input v-model.number="draft.minutes" type="number" class="field" min="1" max="525600" required />
      </label>
      <template v-else>
        <label v-if="draft.frequency === 'once'">日期<input v-model="draft.date" type="date" class="field" required /></label>
        <div v-if="draft.frequency === 'weekly'" class="week">
          <label v-for="(day, i) in weekdays" :key="day">
            <input v-model="draft.days" type="checkbox" :value="i + 1" />{{ day }}
          </label>
        </div>
        <label>本地时间<input v-model="draft.time" class="field" type="time" required /></label>
      </template>
      <div class="row">
        <span class="spacer" />
        <UiButton quaternary @click="draft = undefined">取消</UiButton>
        <UiButton type="primary" attr-type="submit" :loading="saving">保存任务</UiButton>
      </div>
    </form>
    <p v-else-if="error" class="failure">{{ error }}</p>
    <template v-else-if="!loading">
      <div class="row bar">
        <small>{{ enabled }} 个已启用</small><span class="spacer" />
        <UiButton size="small" @click="edit()"><Plus />新建</UiButton>
        <UiButton size="small" type="primary" @click="emit('compose')"><Sparkles />让 AI 新建</UiButton>
      </div>
      <div v-if="!tasks.length" class="empty">
        <CalendarClock />
        <h3>还没有定时任务</h3>
        <p>在聊天中告诉橙子，什么时候做什么事。</p>
        <button @click="emit('compose', undefined, example)">“{{ example }}”</button>
      </div>
      <article v-for="task in tasks" :key="task.id">
        <div class="row">
          <strong>{{ task.title }}</strong><span class="spacer" />
          <small v-if="task.last?.status === 'running'" class="row accent"><LoaderCircle class="spin" />运行中</small>
          <small v-else-if="!task.enabled">{{ finished(task) ? '已结束' : '已暂停' }}</small>
        </div>
        <div class="row cycle" :class="{ accent: task.enabled }"><Clock3 />{{ cycle(task) }}</div>
        <p class="prompt" :title="task.prompt">{{ task.prompt }}</p>
        <small v-if="task.next">下次执行 · {{ format(task.next) }}</small>
        <div v-if="task.last" class="row last">
          <small>{{ task.last.status === 'running' ? '开始时间' : task.last.status === 'done' ? '上次完成' : '上次失败' }} · {{ format(task.last.started) }}</small>
          <button v-if="task.last.chatId && chats.some(c => c.id === task.last?.chatId)" class="accent"
            @click="emit('result', task.last.chatId)">查看对话</button>
        </div>
        <button v-if="retained.has(task.id)" class="accent takeover"
          @click="act({ type: 'switch-profile', id: retained.get(task.id)! })">进入保留的任务空间 ↗</button>
        <small v-if="task.last?.error" class="failure">{{ task.last.error }}</small>
        <div class="row actions">
          <UiButton size="tiny" quaternary @click="emit('compose', task)"><Sparkles />让 AI 修改</UiButton>
          <span class="spacer" />
          <button v-if="task.last?.runId" class="ico" title="停止本次执行" @click="api.stop(task.last.runId)"><Square /></button>
          <button v-if="task.enabled || !finished(task)" class="ico" :disabled="saving"
            :title="task.enabled ? '暂停任务' : '恢复任务'" @click="change({ action: task.enabled ? 'pause' : 'resume', id: task.id })">
            <Pause v-if="task.enabled" /><Play v-else />
          </button>
          <button class="ico" title="编辑任务" @click="edit(task)"><Pencil /></button>
          <button class="ico" title="删除任务" :disabled="saving || task.last?.status === 'running'" @click="remove(task)"><Trash2 /></button>
        </div>
      </article>
    </template>
    <small class="note">{{ model ? '任务按本地时间使用执行时选中的模型。' : '请先配置模型服务。' }}每次在独立的临时空间中执行，不继承登录状态。退出浏览器后临时空间会清除，错过的任务下次启动时补跑一次。结果保存在当前空间的历史对话中。</small>
  </section>
</template>

<style scoped>
.schedules { flex:1; overflow:auto; padding:16px; overflow-wrap:anywhere }
.bar { margin-bottom:16px }
.accent,.actions .ui-btn { color:var(--accent) }
.empty { text-align:center; margin:clamp(36px,10vh,110px) 6px 32px }
.empty>svg { width:38px; height:38px; color:var(--accent); stroke-width:1.5 }
.empty h3 { margin:16px 0 8px; font-size:17px }
.empty p,.prompt { font-size:13px; line-height:1.6; color:var(--secondary) }
.empty button { max-width:320px; background:var(--tint); padding:12px 16px; border-radius:12px; line-height:1.7; font-size:13px; text-align:left }
.empty button:hover { box-shadow:inset 0 0 0 1px var(--accent) }
article { background:var(--canvas); border:1px solid var(--line); border-radius:13px; padding:14px 14px 8px; margin-bottom:12px }
article small { flex:none }
.cycle { font-size:13px; font-variant-numeric:tabular-nums; margin-top:9px; white-space:pre-wrap }
.prompt { display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden; user-select:text; margin:9px 0 }
.last { flex-wrap:wrap; font-size:12px }
.takeover { display:block; font-size:12px; margin:6px 0 }
.actions { border-top:1px solid var(--line); margin-top:10px; padding-top:6px; gap:3px }
.schedules svg:not(.empty>svg) { width:15px; height:15px }
.note { display:block; padding:6px 2px; margin-top:12px }
textarea { resize:vertical; line-height:1.6 }
.week { display:grid; grid-template-columns:repeat(7,1fr); gap:5px }
.week label { position:relative; padding:8px 0; border-radius:8px; text-align:center; background:var(--soft) }
.week label:has(:checked) { background:var(--tint); color:var(--accent); font-weight:650 }
.week label:focus-within { outline:2px solid var(--focus) }
.week input { position:absolute; inset:0; width:100%; height:100%; cursor:pointer; opacity:0 }
</style>
