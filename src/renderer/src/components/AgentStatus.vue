<script setup lang="ts">
import type { AgentActivity } from '../../../shared/types'

defineProps<{ activity?: AgentActivity }>()
const labels = { running: '正在执行', done: '上一步', failed: '未完成', cancelled: '已停止' }
</script>

<template>
  <span class="row agent-status" role="status">
    <i :class="activity?.status" aria-hidden="true" />
    <b>AI</b>
    <span v-if="activity" :class="activity.status">{{ labels[activity.status] }}</span>
    <span v-else>等待操作</span>
    <strong v-if="activity" :key="activity.id" class="clip">
      {{ activity.title }}<template v-if="activity.target?.label">「{{ activity.target.label }}」</template>
    </strong>
  </span>
</template>

<style scoped>
.agent-status { font-size:13px; white-space:nowrap; color:var(--muted) }
b,.running { color:var(--accent) }
.failed { color:var(--danger) }
strong { color:var(--ink); font-weight:550; animation:enter .22s ease-out }
i { flex:none; width:7px; height:7px; margin:0 2px; border-radius:50%; background:currentColor }
i.running { box-shadow:0 0 0 3px var(--tint); animation:pulse 1s ease-in-out infinite alternate }
i.done { color:var(--success) }
@keyframes pulse { to { opacity:.55 } }
@keyframes enter { from { transform:translateY(3px); opacity:.5 } }
</style>
