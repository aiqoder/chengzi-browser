<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Turn } from '../../../shared/types'
import CheckIcon from './icons/CheckIcon.vue'
import CheckSquareIcon from './icons/CheckSquareIcon.vue'
import ChevronDownIcon from './icons/ChevronDownIcon.vue'
import UiButton from './ui/UiButton.vue'
import UiProgress from './ui/UiProgress.vue'

const props = defineProps<{ turn: Turn; running: boolean }>()
const plan = computed(() => props.turn.plan ?? [])
const completed = computed(() => plan.value.filter(item => item.status === 'completed').length)
const tasks = computed(() => new Set(props.turn.steps.filter(step => step.task).map(step => step.title)))
const collapsed = ref(true)
</script>

<template>
  <div class="turn-process">
    <section class="plan">
      <UiButton
        block quaternary size="tiny" class="process-head" :aria-expanded="!collapsed"
        @click="collapsed = !collapsed"
      >
        <CheckSquareIcon class="plan-icon" width="14" height="14" />
        计划
        <span class="count">{{ completed }}/{{ plan.length }}</span>
        <UiProgress class="progress-bar" aria-label="计划进度" :percentage="100 * completed / plan.length" />
        <ChevronDownIcon class="chevron" width="10" height="10" />
      </UiButton>
      <ol v-show="!collapsed" class="todos">
        <li v-for="(item, index) in plan" :key="index" :class="[item.status, { live: running && item.status === 'in_progress' }]">
          <span class="mark" aria-hidden="true">
            <CheckIcon v-if="item.status === 'completed'" width="11" height="11" />
          </span>
          <span class="todo-text">{{ item.text }}</span>
          <span v-if="item.status === 'in_progress'" class="hint">{{ running ? '进行中' : '未完成' }}</span>
          <span v-else-if="tasks.has(item.text)" class="hint">已交给子 Agent</span>
        </li>
      </ol>
    </section>
  </div>
</template>

<style scoped>
.turn-process {
  --fg: var(--ec-fg, var(--ink));
  --dim: var(--ec-fg-muted, var(--muted));
  --highlight: var(--ec-accent, var(--accent));
  --ok: var(--ec-success, var(--highlight));
  --line-color: var(--ec-border, var(--edge));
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
.plan {
  position: relative;
  overflow: hidden;
  border: 1px solid var(--line-color);
  border-radius: 10px;
  background: var(--ec-canvas-inset, var(--soft));
}
.plan::before {
  content: '';
  position: absolute;
  inset: 0 auto 0 0;
  width: 2px;
  background: linear-gradient(var(--highlight), color-mix(in srgb, var(--highlight) 25%, transparent));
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
.plan .process-head { padding: 8px 10px 8px 11px }
.process-head:hover:not(:disabled) { background: var(--ec-canvas-inset, var(--hover)); color: var(--fg) }
.count { font: 9.5px/1.6 var(--mono); color: var(--dim) }
.plan .count { padding: 0 5px; border-radius: 4px; background: var(--ec-canvas-inset, var(--hover)) }
.plan-icon { color: var(--highlight) }
.plan .progress-bar { width: 80px; height: 4px; margin-left: auto; background: var(--line-color) }
.progress-bar :deep(.fill) { background: var(--ok); transition: width .4s ease }
.chevron { color: var(--dim); transition: transform .18s }
[aria-expanded="true"] .chevron { transform: rotate(180deg) }
.todos { margin: 0; padding: 0; list-style: none }
.todos { padding: 0 11px 8px }
.todos li { display: flex; align-items: flex-start; gap: 7px; padding: 3px 0 }
.mark {
  display: grid;
  place-items: center;
  flex: none;
  width: 14px;
  height: 14px;
  margin-top: 1.5px;
  border: 1px solid color-mix(in srgb, currentColor 55%, transparent);
  border-radius: 50%;
  transition: color .18s, background .18s;
}
.completed .mark, .live .mark { color: var(--ok); background: color-mix(in srgb, currentColor 10%, transparent) }
.completed .todo-text { text-decoration: line-through }
.live .mark { color: var(--highlight) }
.live .mark::after {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  border: 1.5px solid currentColor;
  border-right-color: transparent;
  animation: rotate-mark .8s linear infinite;
}
@keyframes rotate-mark { to { transform: rotate(360deg) } }
.live .todo-text { font-weight: 600; color: var(--fg) }
.hint { flex: none; font-size: 9.5px; line-height: 17px }
.todos { max-height: min(28vh, 260px); overflow: auto }
@media (prefers-reduced-motion: reduce) { .live .mark::after { animation: none } }
</style>
