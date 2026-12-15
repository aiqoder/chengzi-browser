<script setup lang="ts">
import { computed } from 'vue'
import type { TimelineStep } from '../../../shared/types'
import CheckIcon from './icons/CheckIcon.vue'
import ChevronDownIcon from './icons/ChevronDownIcon.vue'
import GitBranchIcon from './icons/GitBranchIcon.vue'
import MinusIcon from './icons/MinusIcon.vue'
import RefreshIcon from './icons/RefreshIcon.vue'
import XSmallIcon from './icons/XSmallIcon.vue'
import UiButton from './ui/UiButton.vue'

const props = defineProps<{
  step: TimelineStep
  groups: Map<string, TimelineStep[]>
  running: boolean
  now: number
}>()
const emit = defineEmits<{ toggle: [stepId: string]; retry: [] }>()

const labels = { running: '运行中', done: '已完成', failed: '失败', cancelled: '已取消' }
const status = computed(() => !props.running && props.step.status === 'running' ? 'cancelled' : props.step.status)
const open = computed(() => !!props.step.expanded)
const children = computed(() => props.groups.get(props.step.id) ?? [])
const duration = computed(() => {
  const ms = status.value === 'running' ? props.now - props.step.started : props.step.duration
  if (ms == null) return '—'
  const seconds = Math.max(0, ms) / 1000
  return seconds < 60 ? `${seconds.toFixed(1)}s` : `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s`
})

// The event producer supplies a command summary, never evaluate code or expose raw JSON in the row.
function firstLine(value = '', limit = 160) {
  const line = value.slice(0, limit + 1).trim().split(/\r?\n/, 1)[0]
  if (/^(?:\{|\[\s*["{])/.test(line)) return ''
  return line.length > limit ? `${line.slice(0, limit)}…` : line
}
const args = computed(() => firstLine(props.step.args, props.step.task ? 80 : 160))
const result = computed(() => firstLine(props.step.result))
const preview = computed(() => {
  if (status.value === 'failed') return result.value || labels.failed
  if (status.value === 'cancelled') return labels.cancelled
  return result.value
})
</script>

<template>
  <li class="event" :class="[status, { task: step.task }]">
    <span class="node" :title="labels[status]" role="img" :aria-label="labels[status]">
      <CheckIcon v-if="status === 'done'" />
      <XSmallIcon v-else-if="status === 'failed'" :stroke-width="2.4" />
      <MinusIcon v-else-if="status === 'cancelled'" />
    </span>
    <div class="event-body">
      <UiButton
        block quaternary size="tiny" class="summary" :aria-expanded="open"
        :title="[step.title, args, preview].filter(Boolean).join(' · ')" @click="emit('toggle', step.id)"
      >
        <span v-if="step.task" class="badge"><GitBranchIcon width="11" height="11" />子 Agent</span>
        <span class="name clip">{{ step.title }}</span>
        <template v-if="step.task">
          <span class="task-state">{{ labels[status] }} · {{ children.length }} 步</span>
        </template>
        <template v-else>
          <span v-if="args" class="args clip">{{ args }}</span>
          <span v-if="preview" class="preview clip">{{ preview }}</span>
        </template>
        <span class="duration">{{ duration }}</span>
        <ChevronDownIcon class="chevron" width="10" height="10" />
      </UiButton>
      <div v-if="open" class="details">
        <div v-if="step.task" class="description"><b>子任务：</b>{{ step.args || step.title }}</div>
        <div v-else class="detail"><span>调用</span><code>{{ step.args || step.title }}</code></div>
        <ol v-if="children.length" class="nested">
          <TimelineRow
            v-for="child in children" :key="child.id" :step="child" :groups="groups"
            :running="running" :now="child.status === 'running' ? now : 0"
            @toggle="emit('toggle', $event)" @retry="emit('retry')"
          />
        </ol>
        <div v-if="!step.task || step.result" class="detail">
          <span>结果</span><code class="output">{{ step.result || labels[status] }}</code>
        </div>
        <UiButton v-if="status === 'failed'" class="retry" quaternary size="tiny" :disabled="running" @click="emit('retry')">
          <RefreshIcon width="11" height="11" />重试本轮
        </UiButton>
        <div v-if="step.task" class="task-foot">独立上下文 · 以 JSON 回传摘要 · 失败可重试本轮</div>
      </div>
    </div>
  </li>
</template>

<style scoped>
.event {
  --state: var(--dim);
  --blue: var(--ec-icon-blue, var(--highlight));
  --node: 19px;
  --axis: color-mix(in srgb, var(--fg) 12%, transparent);
  position: relative;
  display: grid;
  grid-template-columns: var(--node) minmax(0, 1fr);
  gap: 7px;
  color: var(--dim);
}
.event:not(:last-child)::before {
  content: '';
  position: absolute;
  left: calc((var(--node) - 1px) / 2);
  top: calc(var(--node) + 3px);
  bottom: -3px;
  width: 1px;
  background: var(--axis);
}
.event.done { --state: var(--ok) }
.event.failed { --state: var(--bad) }
.event.running { --state: var(--highlight) }
.node {
  display: grid;
  place-items: center;
  width: var(--node);
  height: var(--node);
  margin-top: 3px;
  color: var(--state);
  background: color-mix(in srgb, currentColor 10%, transparent);
  border: 1px solid color-mix(in srgb, currentColor 50%, transparent);
  border-radius: 50%;
  transition: color .18s, background .18s, border-color .18s;
}
.node svg { width: 70%; height: 70% }
.running > .node::after {
  content: '';
  width: 50%;
  aspect-ratio: 1;
  border: 1.5px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: rotate-node .8s linear infinite;
}
@keyframes rotate-node { to { transform: rotate(360deg) } }
.event .summary {
  justify-content: flex-start;
  gap: 6px;
  min-height: 25px;
  padding: 0 4px 0 2px;
  border: 0;
  border-radius: 6px;
  color: var(--dim);
  font: 10px/1.4 var(--mono);
  outline-offset: -2px;
  text-align: left;
}
.summary:hover:not(:disabled) { background: var(--ec-canvas-inset, var(--hover)); color: var(--dim) }
.name {
  flex: 0 1 auto;
  min-width: min(4em, 30%);
  color: var(--fg);
  font: 550 11.5px/1.4 system-ui, sans-serif;
}
.args { flex: 1 2 auto }
.preview { flex: 0 2 auto; max-width: 34%; margin-left: auto; font-size: 9.5px }
.duration { margin-left: auto; font-size: 9.5px; font-variant-numeric: tabular-nums }
.preview + .duration, .task-state + .duration { margin-left: 0 }
.chevron { transition: transform .18s }
[aria-expanded="true"] .chevron { transform: rotate(180deg) }
.cancelled > .event-body > .summary .name { color: var(--dim) }
.failed > .event-body > .summary :is(.name, .preview),
.failed > .event-body > .summary .duration,
.running > .event-body > .summary .duration,
.task-state, .output { color: var(--state) }
.failed > .event-body > .summary .preview { max-width: 50%; flex-shrink: 1 }
.details { padding: 0 4px 4px 2px }
.detail {
  display: grid;
  grid-template-columns: 30px minmax(0, 1fr);
  gap: 5px;
  border-top: 1px dashed var(--line-color);
  font-size: 9.5px;
  line-height: 19px;
}
.detail code {
  font: 10px/19px var(--mono);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 190px;
  overflow: auto;
  user-select: text;
}
.event .retry { margin: 2px 0; font-size: 10px; color: var(--bad) }
.task { padding: 3px 0 }
.task:not(:last-child)::before { top: calc(var(--node) + 9px) }
.event:has(+ .task)::before { bottom: -9px }
.task > .node { margin-top: 6px }
.task > .event-body {
  border-radius: 10px;
  border: 1px solid color-mix(in srgb, var(--blue) 26%, transparent);
  background: linear-gradient(color-mix(in srgb, var(--blue) 7%, transparent), transparent);
}
.task > .event-body > .summary { min-height: 29px; padding: 5px 8px }
.badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 4px;
  border-radius: 4px;
  font: 500 9px/1.5 system-ui, sans-serif;
  color: color-mix(in srgb, var(--blue) 80%, var(--fg));
  background: color-mix(in srgb, var(--blue) 10%, transparent);
}
.task-state { margin-left: auto; font-size: 9.5px }
.task > .event-body > .details { padding: 0 9px 7px; border-top: 1px dashed var(--line-color) }
.description {
  max-height: 120px; overflow: auto; white-space: pre-wrap; user-select: text;
  margin: 7px 0;
  border-left: 2px solid color-mix(in srgb, var(--blue) 45%, transparent);
  padding-left: 7px;
  font-size: 10.5px;
  line-height: 1.6;
}
.description b { color: var(--fg) }
.nested {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 126px;
  overflow: auto;
}
.nested .event { --node: 15px; --axis: color-mix(in srgb, var(--blue) 32%, transparent); gap: 6px }
.nested .summary { min-height: 21px }
.nested .name { font-size: 10.5px; font-weight: 500 }
.task-foot { margin-top: 6px; padding-top: 5px; border-top: 1px dashed var(--line-color); font-size: 9.5px }
@container (width < 380px) {
  .task > .event-body > .summary { padding-inline: 4px; gap: 4px }
  .badge svg { display: none }
  .name { min-width: 2em }
}
@media (prefers-reduced-motion: reduce) {
  .running > .node::after { animation: none }
}
</style>
