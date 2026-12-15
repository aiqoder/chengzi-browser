<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { ChevronDown, Square, Terminal, X } from 'lucide-vue-next'
import type { BackgroundOutput, BackgroundTask } from '../../../../shared/types'
import { api, cleanError, panel, toast } from '@/stores/browser'

// Keyed by conversation in ChatPanel, including when viewing a read-only conversation.
const props = defineProps<{ profile: string; sessionId: string; visible: boolean }>()
const tasks = ref<BackgroundTask[]>([])
const open = ref(false)
const selected = ref('')
const log = ref<BackgroundOutput>()
const pending = ref(new Set<string>())
const labels = { running: '运行中', stopped: '已停止', done: '已完成', failed: '失败' }
const active = computed(() => tasks.value.filter(task => task.status === 'running'))
const first = computed(() => active.value[0] ?? tasks.value[0])
const current = computed(() => tasks.value.find(task => task.id === selected.value))
let revision = 0
async function refresh() {
  const version = ++revision
  try {
    const list = await api.backgroundTasks(props.profile, props.sessionId)
    if (version !== revision) return
    tasks.value = list
    if (!current.value) selected.value = ''
    if (!list.length) open.value = false
  } catch (error) {
    if (version === revision) toast(cleanError(error))
  }
}
const unsubscribe = api.onBackgroundChanged(id => {
  if (id === props.sessionId) void refresh()
})
onUnmounted(() => { revision++; unsubscribe() })
void refresh()

function toggle() {
  open.value = !open.value
  if (open.value && tasks.value.length === 1) selected.value = first.value.id
}

// Only request bounded logs for the visible, expanded row.
watch(() => panel.value && props.visible && open.value && current.value, (task, _, cleanup) => {
  let stale = false
  let timer: number | undefined
  cleanup(() => { stale = true; clearTimeout(timer) })
  if (!task) return
  async function read(id: string) {
    try {
      const result = await api.backgroundOutput(props.profile, props.sessionId, id)
      if (stale) return
      log.value = result
      if (result.status === 'running') timer = window.setTimeout(() => read(id), 1000)
    } catch {
      if (!stale) { selected.value = ''; void refresh() }
    }
  }
  void read(task.id)
})
async function change(task: BackgroundTask) {
  const { profile, sessionId } = props
  pending.value.add(task.id)
  try {
    if (task.status === 'running') await api.stopBackground(profile, sessionId, task.id)
    else await api.dismissBackground(profile, sessionId, task.id)
  } catch (error) { toast(cleanError(error)) }
  finally { pending.value.delete(task.id) }
}
</script>

<template>
  <section v-if="first" class="background" aria-label="后台任务">
    <div class="row">
      <button class="row heading" :aria-expanded="open" @click="toggle">
        <Terminal /><strong>后台任务</strong>
        <span v-if="!open" class="clip command" :title="first.command">{{ first.command }}</span>
        <span class="status" :class="first.status">{{ tasks.length === 1 ? labels[first.status] : active.length ? active.length + ' 个运行中' : tasks.length + ' 个已结束' }}</span>
        <ChevronDown class="arrow" />
      </button>
      <button v-if="!open && active.length === 1" class="action" :disabled="pending.has(first.id)"
        :title="'停止 ' + first.command" aria-label="停止后台任务" @click="change(first)"><Square fill="currentColor" /></button>
    </div>
    <ul v-if="open">
      <li v-for="task in tasks" :key="task.id">
        <div class="row">
          <button class="row task" :aria-expanded="task.id === selected" :title="task.command"
            @click="selected = task.id === selected ? '' : task.id">
            <ChevronDown class="arrow" />
            <span class="clip command">{{ task.command }}</span>
            <span class="status" :class="task.status">{{ labels[task.status] }}</span>
          </button>
          <button class="action" :disabled="pending.has(task.id)" :title="task.status === 'running' ? '停止后台任务' : '移除记录'"
            :aria-label="task.status === 'running' ? '停止后台任务' : '移除记录'" @click="change(task)">
            <Square v-if="task.status === 'running'" fill="currentColor" /><X v-else />
          </button>
        </div>
        <div v-if="task.id === selected" class="details">
          <div>{{ task.cwd }} · {{ new Date(task.started).toLocaleTimeString() }}
            <span v-if="task.exitCode != null"> · 退出码 {{ task.exitCode }}</span>
          </div>
          <code>{{ task.command }}</code>
          <template v-if="log?.id === task.id">
            <div v-if="log.truncated">仅显示最近 8000 个字符</div>
            <pre>{{ log.output || '暂无输出' }}</pre>
          </template>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.background { margin:0 12px; padding:2px 5px; color:var(--secondary); background:var(--soft); border-radius:11px; font-size:11px }
.row { gap:4px }
.heading,.task { flex:1; min-width:0; padding:6px; gap:7px; border-radius:7px; white-space:nowrap }
button:hover { background:var(--hover) }
svg { flex:none; width:13px; height:13px }
.heading strong { color:var(--ink); font-size:12px }
.command,code,pre { font:11px/1.55 ui-monospace,monospace }
.command { text-align:left }
.status { margin-left:auto; color:var(--muted) }
.running { color:var(--ec-success) }
.failed,.action:hover { color:var(--ec-danger) }
.action { display:grid; place-items:center; width:24px; height:24px; border-radius:6px }
.action svg { width:11px; height:11px }
[aria-expanded=false] .arrow { transform:rotate(-90deg) }
ul { list-style:none; padding:0; margin:0; max-height:min(24vh,210px); overflow:auto }
li { border-top:1px solid var(--line) }
.details { padding:4px 8px 8px; overflow-wrap:anywhere; user-select:text; color:var(--muted) }
code,pre { display:block; white-space:pre-wrap; color:var(--ink); margin:4px 0 0 }
pre { padding:6px; background:var(--paper); border-radius:6px }
</style>
