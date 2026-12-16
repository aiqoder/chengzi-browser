<script setup lang="ts">
import type { AgentActivity } from '../../../shared/types'

defineProps<{ activity?: AgentActivity }>()
const labels = { running: '正在执行', done: '上一步', failed: '未完成', cancelled: '已停止' }
</script>

<template>
  <span class="row agent-status" role="status">
    <span class="wave" aria-hidden="true"><i /><i /><i /><i /><i /></span>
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
.wave { display:flex; align-items:center; gap:2px; height:20px }
i { width:3px; height:8px; border-radius:4px; background:linear-gradient(#28cacc,#557df5); animation:pulse .8s ease-in-out infinite alternate }
i:nth-child(2),i:nth-child(4) { height:15px; animation-delay:-.35s }
i:nth-child(3) { height:19px; animation-delay:-.65s }
i:nth-child(4) { animation-delay:-.2s }
i:nth-child(5) { animation-delay:-.5s }
@keyframes pulse { from { transform:scaleY(.35) } to { transform:scaleY(1) } }
@keyframes enter { from { transform:translateY(3px); opacity:.5 } }
</style>
