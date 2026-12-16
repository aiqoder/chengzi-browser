<script setup lang="ts">
import { ref } from 'vue'
import { ChevronLeft } from 'lucide-vue-next'
import type { ScheduledTask, TaskChange, TaskSpec } from '../../../shared/types'
import { model, toast } from '@/stores/browser'
import UiButton from './ui/UiButton.vue'

const props = defineProps<{ task?: ScheduledTask; saving: boolean }>()
const emit = defineEmits<{ cancel: []; save: [change: TaskChange] }>()
const { task } = props
const editing = task?.id
const weekdays = ['一', '二', '三', '四', '五', '六', '日']
const draft = ref<TaskSpec>({
  title: task?.title ?? '', prompt: task?.prompt ?? '', frequency: task?.frequency ?? 'daily',
  time: task?.time ?? '09:00', date: task?.date ?? '', minutes: task?.minutes ?? 60,
  days: task?.days ? [...task.days] : [1, 2, 3, 4, 5]
})
function save() {
  const { title, prompt, frequency, minutes, date, time, days } = draft.value
  const spec: TaskSpec = { title, prompt, frequency }
  if (frequency === 'interval') spec.minutes = minutes
  else spec.time = time
  if (frequency === 'once') spec.date = date
  if (frequency === 'weekly') {
    if (!days?.length) return toast('请至少选择一个星期几')
    spec.days = [...days]
  }
  emit('save', editing ? { ...spec, action: 'update', id: editing } : { ...spec, action: 'create' })
}
</script>

<template>
  <form class="stack" @submit.prevent="save">
    <div class="row">
      <button type="button" class="ico" title="返回任务列表" @click="emit('cancel')"><ChevronLeft /></button>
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
    <small>{{ model ? '按本地时间运行，使用执行时选中的模型。' : '请先配置模型服务。' }}任务在独立空间运行，不继承登录状态。</small>
    <div class="row">
      <span class="spacer" />
      <UiButton quaternary @click="emit('cancel')">取消</UiButton>
      <UiButton type="primary" attr-type="submit" :loading="saving">保存任务</UiButton>
    </div>
  </form>
</template>

<style scoped>
form { max-width:580px; margin:0 auto; padding:16px 32px 24px; overflow-wrap:anywhere }
textarea { resize:vertical; line-height:1.6 }
.week { display:grid; grid-template-columns:repeat(7,1fr); gap:5px }
.week label { position:relative; padding:8px 0; border-radius:8px; text-align:center; background:var(--soft) }
.week label:has(:checked) { background:var(--tint); color:var(--accent); font-weight:650 }
.week label:focus-within { outline:2px solid var(--focus) }
.week input { position:absolute; inset:0; width:100%; height:100%; cursor:pointer; opacity:0 }
</style>
