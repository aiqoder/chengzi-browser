<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { TimelineStep, TodoItem } from '../../../shared/types'
import ChevronDownIcon from './icons/ChevronDownIcon.vue'
import UiButton from './ui/UiButton.vue'
import ChatFiles from './ChatFiles.vue'
import TimelineRow from './TimelineRow.vue'

const props = defineProps<{
  workspace?: string
  steps: TimelineStep[]
  plan?: TodoItem[]
  running: boolean
  duration?: number
  collapsed?: boolean
}>()
const emit = defineEmits<{
  'update:collapsed': [value: boolean]
  toggle: [stepId: string]
  retry: []
}>()

const completed = computed(() => props.plan?.filter(item => item.status === 'completed').length ?? 0)
const failed = computed(() => props.steps.filter(step => step.status === 'failed').length)
const agents = computed(() => props.steps.filter(step => step.task).length)
const summary = computed(() => {
  const active = props.plan?.find(item => item.status === 'in_progress')
  if (props.running) return active?.text || '执行过程'
  if (props.plan && completed.value < props.plan.length) return '计划未完成'
  if (props.duration == null) return '执行过程'
  const seconds = Math.round(props.duration / 1000)
  const elapsed = seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
  return `用时 ${elapsed}`
})
const groups = computed(() => {
  const byParent = new Map<string, TimelineStep[]>()
  for (const step of props.steps) {
    const key = step.parent || ''
    if (!byParent.has(key)) byParent.set(key, [])
    byParent.get(key)!.push(step)
  }
  return byParent
})

// 未手动展开时只预览最近三项，避免长任务把回复推出视口。
const roots = computed(() => groups.value.get('') ?? [])
const preview = computed(() => props.running && props.collapsed == null)
const expanded = computed(() => props.collapsed === false || (preview.value && roots.value.length <= 3))
const visible = computed(() => expanded.value ? roots.value : preview.value ? roots.value.slice(-3) : [])

const now = ref(Date.now())
watch(() => props.running && visible.value.length > 0 && props.steps.some(step => step.status === 'running'),
  (active, _, onCleanup) => {
    if (!active || typeof window === 'undefined') return
    now.value = Date.now()
    const timer = window.setInterval(() => { now.value = Date.now() }, 100)
    onCleanup(() => window.clearInterval(timer))
  }, { immediate: true })
</script>

<template>
  <div v-if="plan?.length || steps.length" class="turn-process" role="group" aria-label="执行时间线">
    <UiButton block quaternary size="tiny" class="process-head overview" :aria-expanded="expanded"
      :title="summary" @click="emit('update:collapsed', expanded)">
      <span class="clip label">{{ summary }}</span>
      <ChevronDownIcon class="chevron" width="12" height="12" />
      <span v-if="plan?.length" class="count">计划 {{ completed }}/{{ plan.length }}</span>
      <span v-if="agents" class="count">{{ agents }} 子 Agent</span>
      <span v-if="steps.length" class="count">{{ steps.length }} 步</span>
      <span v-if="failed" class="failed">{{ failed }} 失败</span>
    </UiButton>
    <ol v-if="visible.length" class="events">
      <TimelineRow
        v-for="step in visible" :key="step.id" :step="step" :groups="groups"
        :running="running" :now="step.status === 'running' ? now : 0"
        @toggle="emit('toggle', $event)" @retry="emit('retry')"
      />
    </ol>
    <ChatFiles :steps="steps" :workspace="workspace" />
  </div>
</template>

<style scoped>
.turn-process {
  --fg: var(--ec-fg, var(--ink));
  --dim: var(--ec-fg-muted, var(--muted));
  --highlight: var(--ink);
  --ok: var(--dim);
  --line-color: var(--line);
  --bad: var(--ec-danger, var(--danger));
  --mono: ui-monospace, 'SFMono-Regular', Consolas, monospace;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 6px;
  margin: 4px 0 16px;
  padding: 7px 10px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--soft);
  color: var(--dim);
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.turn-process .process-head {
  justify-content: flex-start;
  gap: 6px;
  min-height: 25px;
  padding: 0 4px 0 1px;
  border: 0;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 450;
  color: var(--dim);
  outline-offset: -2px;
}
.process-head:hover:not(:disabled) { background: var(--ec-canvas-inset, var(--hover)); color: var(--fg) }
.count { font-size: 11px; color: var(--dim) }
.chevron { color: var(--dim); transition: transform .18s }
.events { margin: 0; border-top: 1px solid var(--line); padding: 8px 0 2px; list-style: none }
.failed { font-size: 11px; color: var(--bad) }
.overview .label { text-align: left }
.overview > svg { flex: none; width: 14px; height: 14px; color: var(--dim) }
.overview .chevron { width:12px; height:12px; margin-right:auto; transform:rotate(-90deg) }
.overview[aria-expanded=true] .chevron { transform:none }
.overview .count { flex: none }
@container (width < 370px) {
  .turn-process .overview { gap: 4px }
  .overview .count { font-size: 9px }
}
@media (prefers-reduced-motion: reduce) {
  .turn-process :deep(*) { animation: none !important; transition: none !important }
}
</style>
