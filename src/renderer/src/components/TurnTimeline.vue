<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ListChecks, LoaderCircle } from 'lucide-vue-next'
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
  collapsed?: boolean
}>()
const emit = defineEmits<{
  'update:collapsed': [value: boolean]
  toggle: [stepId: string]
  retry: []
}>()

const completed = computed(() => props.plan?.filter(item => item.status === 'completed').length ?? 0)
const failed = computed(() => props.steps.filter(step => step.status === 'failed').length)
const expanded = computed(() => props.collapsed === false)
const agents = computed(() => props.steps.filter(step => step.task).length)
const summary = computed(() => {
  const live = props.steps.find(step => step.status === 'running')
  if (live) return live.title
  const active = props.plan?.find(item => item.status === 'in_progress')
  if (props.running) return active?.text || '正在生成回答…'
  if (props.plan && completed.value < props.plan.length) return '计划未完成'
  return '执行过程'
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

// Share a clock across parallel tasks, and stop it for collapsed or historical turns.
const now = ref(Date.now())
watch(() => props.running && expanded.value && props.steps.some(step => step.status === 'running'),
  (active, _, onCleanup) => {
    if (!active || typeof window === 'undefined') return
    now.value = Date.now()
    const timer = window.setInterval(() => { now.value = Date.now() }, 100)
    onCleanup(() => window.clearInterval(timer))
  }, { immediate: true })
</script>

<template>
  <div v-if="plan?.length || steps.length" class="turn-process">
    <UiButton block quaternary size="tiny" class="process-head overview" :aria-expanded="expanded"
      :title="summary" @click="emit('update:collapsed', expanded)">
      <LoaderCircle v-if="running" class="spin" /><ListChecks v-else />
      <span class="clip label">{{ summary }}</span>
      <span v-if="plan?.length" class="count">计划 {{ completed }}/{{ plan.length }}</span>
      <span v-if="agents" class="count">{{ agents }} 子 Agent</span>
      <span v-if="steps.length" class="count">{{ steps.length }} 步</span>
      <span v-if="failed" class="failed">{{ failed }} 失败</span>
      <ChevronDownIcon class="chevron" width="10" height="10" />
    </UiButton>
    <ol v-if="expanded && steps.length" class="events">
      <TimelineRow
        v-for="step in groups.get('')" :key="step.id" :step="step" :groups="groups"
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
  --bad: var(--ec-danger, var(--danger));
  --mono: ui-monospace, 'SFMono-Regular', Consolas, monospace;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 7px;
  margin-bottom: 10px;
  color: var(--dim);
  font-size: 11.5px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.turn-process .process-head {
  justify-content: flex-start;
  gap: 7px;
  min-height: 25px;
  padding: 0 4px 0 1px;
  border: 0;
  border-radius: 6px;
  font-size: 11.5px;
  font-weight: 550;
  color: var(--fg);
  outline-offset: -2px;
}
.process-head:hover:not(:disabled) { background: var(--ec-canvas-inset, var(--hover)); color: var(--fg) }
.count { font: 9.5px/1.6 var(--mono); color: var(--dim) }
.chevron { color: var(--dim); transition: transform .18s }
[aria-expanded="true"] .chevron { transform: rotate(180deg) }
.events { margin: 0; padding: 0; list-style: none }
.failed { font-size: 9.5px; color: var(--bad) }
.overview .label { flex: 1; text-align: left }
.overview > svg { flex: none; width: 14px; height: 14px; color: var(--dim) }
.overview .spin { color: var(--highlight) }
.overview .count { flex: none }
@container (width < 370px) {
  .turn-process .overview { gap: 4px }
  .overview .count { font-size: 9px }
}
@media (prefers-reduced-motion: reduce) {
  .turn-process :deep(*) { animation: none !important; transition: none !important }
}
</style>
