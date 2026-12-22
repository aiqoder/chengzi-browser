<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'
import type { Turn, TurnActivity } from '../../../shared/types'

const props = defineProps<{
  turn: Turn
  activity?: TurnActivity
}>()
const labels = {
  waiting: '等待模型响应', thinking: '正在思考', preparing: '正在准备工具调用',
  executing: '正在执行工具', compacting: '正在压缩上下文', answering: '正在生成回答', stopping: '正在停止'
}
const now = ref(Date.now())
const timer = setInterval(() => { now.value = Date.now() }, 1000)
onUnmounted(() => clearInterval(timer))
const idle = computed(() => Math.floor((now.value - (props.activity?.updated ?? props.turn.started)) / 1000))
const stale = computed(() => idle.value >= 15 && props.activity?.phase !== 'stopping')
const label = computed(() => {
  const phase = props.activity?.phase
  if (!phase) return '正在准备请求'
  if (phase === 'stopping' || phase === 'compacting') return labels[phase]
  const live = props.turn.steps.findLast(step => step.status === 'running')
  if (live) return '执行中 · ' + live.title
  if (stale.value) return phase === 'executing' ? '等待工具返回' : '等待模型响应'
  if (phase === 'waiting' && props.turn.steps.length) return '等待模型处理结果'
  return labels[phase]
})
function duration(seconds: number) {
  return seconds < 60 ? Math.max(0, seconds) + '秒' : Math.floor(seconds / 60) + '分' + seconds % 60 + '秒'
}
</script>

<template>
  <div class="turn-progress" :class="{ stale }">
    <span class="clip phase" role="status" :title="label">{{ label }}</span>
    <span v-if="stale" class="quiet">{{ duration(idle) }}无新进展</span>
    <span v-else-if="activity?.thinkingChars" class="quiet" title="本次思考流已接收的字符数">已接收 {{ activity.thinkingChars }} 字符</span>
    <span v-else-if="activity?.phase === 'answering' && turn.tokenRate" class="quiet">
      {{ turn.estimatedRate ? '≈' : '' }}{{ turn.tokenRate.toFixed(1) }} token/s
    </span>
    <span class="elapsed">已用 {{ duration(Math.floor((now - turn.started) / 1000)) }}</span>
  </div>
</template>

<style scoped>
.turn-progress {
  display:flex; align-items:center; gap:8px; min-height:24px; margin-top:6px;
  color:var(--muted); font-variant-numeric:tabular-nums;
}
.phase { font-size:14px; line-height:24px }
.elapsed,.quiet { flex:none; font-size:11px }
.elapsed { margin-left:auto }
@media (prefers-reduced-motion:no-preference) {
  .turn-progress:not(.stale) .phase {
    color:transparent;
    background:linear-gradient(105deg,var(--muted) 35%,var(--ink) 50%,var(--muted) 65%) 100% 0 / 260% 100%;
    background-clip:text;
    animation:shimmer 2s linear infinite;
  }
}
@keyframes shimmer { to { background-position:-60% 0 } }
@media (forced-colors:active) { .turn-progress .phase { color:CanvasText !important } }
</style>
