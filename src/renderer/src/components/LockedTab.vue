<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { ArrowLeft, LockKeyhole, MousePointer2 } from 'lucide-vue-next'
import type { Tab } from '../../../shared/types'
import { api } from '@/stores/browser'
import AgentStatus from './AgentStatus.vue'

const props = defineProps<{ tab: Tab }>()
defineEmits<{ chat: [] }>()
const preview = ref<{ image?: string; text?: string }>({})
const ratio = ref(1)
const activity = computed(() => props.tab.activity)
// 仅短暂标记本次操作，避免切回旧步骤或网页自行重排后再次指向旧位置。
const recent = ref(false)
watch(() => activity.value?.id, (_, __, cleanup) => {
  const remaining = (activity.value?.started ?? 0) + 3000 - Date.now()
  recent.value = remaining > 0
  if (!recent.value) return
  const timer = window.setTimeout(() => { recent.value = false }, remaining)
  cleanup(() => clearTimeout(timer))
}, { immediate: true })
const marker = computed(() => {
  const step = activity.value
  if (!recent.value || !step?.target || !['running', 'done'].includes(step.status)) return
  const { x, y, width, height } = step.target
  if (x >= 1 || y >= 1 || x + width <= 0 || y + height <= 0) return
  return { left: x * 100 + '%', top: y * 100 + '%', width: width * 100 + '%', height: height * 100 + '%' }
})
function fit(event: Event) {
  const image = event.target as HTMLImageElement
  ratio.value = image.naturalWidth / image.naturalHeight
}

// 仅在观看时取帧。步骤更新时提前刷新，前一帧尚未返回时合并请求。
let stopped = false
let pending = false
let refresh = false
let misses = 0
let timer: number | undefined
async function update() {
  clearTimeout(timer)
  if (pending) { refresh = true; return }
  if (stopped || document.hidden) return
  const { id, url } = props.tab
  if (!url || props.tab.error) return
  pending = true
  const result = await api.taskPreview(id).catch(() => undefined)
  pending = false
  if (stopped) return
  if (props.tab.url === url && result) preview.value = result
  misses = result?.image ? 0 : misses + 1
  const interval = misses > 2 ? 1500 : activity.value?.status === 'running' || misses ? 200 : 650
  timer = window.setTimeout(update, refresh ? 0 : interval)
  refresh = false
}
watch([() => props.tab.url, () => props.tab.error], () => {
  preview.value = {}
  misses = 0
})
watch([() => props.tab.url, () => props.tab.error, () => activity.value?.id, () => activity.value?.status,
  () => !!activity.value?.target], update, { immediate: true, flush: 'post' })
document.addEventListener('visibilitychange', update)
onUnmounted(() => {
  stopped = true
  clearTimeout(timer)
  document.removeEventListener('visibilitychange', update)
})
</script>

<template>
  <section class="locked-page" aria-label="AI 操作中的只读页面">
    <div class="row banner">
      <AgentStatus :activity="activity" />
      <span class="row privacy"><LockKeyhole />只读预览</span>
      <button class="row" @click="$emit('chat')"><ArrowLeft />返回聊天</button>
    </div>
    <div class="stage" :class="{ working: activity }">
      <div v-if="preview.image" class="frame" :style="{ '--ratio': ratio }">
        <img :src="preview.image" alt="任务页面只读预览" draggable="false" @load="fit">
        <div v-if="recent && activity?.effect === 'scan' && !marker" :key="activity.id" class="scan" aria-hidden="true" />
        <div v-if="marker" :key="activity?.id" class="marker" :class="{ click: activity?.effect === 'click' }" :style="marker" aria-hidden="true">
          <div class="pointer"><MousePointer2 /><b>AI</b></div>
        </div>
      </div>
      <article v-else-if="preview.text">
        <small>正文预览</small>
        <h2>{{ tab.title }}</h2>
        <p>{{ preview.text }}</p>
      </article>
      <div v-else class="placeholder">
        <LockKeyhole /><strong class="clip">{{ tab.title }}</strong>
        <span class="muted">{{ tab.error || (tab.url ? '正在获取页面画面…' : '任务结束后自动解锁') }}</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.locked-page { display:grid; grid-template-rows:auto minmax(0,1fr); height:100%; background:var(--canvas) }
.banner { padding:9px 18px; background:var(--paper); font-size:12px; gap:18px }
.privacy,.banner button { flex:none; gap:5px }
.privacy { margin-left:auto; color:var(--muted) }
.banner button { border-radius:8px; padding:6px 10px; background:var(--tint); color:var(--accent); font-weight:550 }
.banner button:hover { box-shadow:inset 0 0 0 1px var(--accent) }
.banner svg { width:14px; height:14px }
.stage { container-type:size; display:grid; place-items:center; position:relative; overflow:hidden; isolation:isolate; background:var(--chrome) }
.stage::after { content:''; position:absolute; inset:0; pointer-events:none; box-shadow:inset 0 0 16px #6087ff33 }
.stage::before { content:''; position:absolute; inset:0; z-index:1; pointer-events:none; padding:3px;
  background:linear-gradient(115deg,#5d81ff,#33dcdd,#7c65ff,#ca8bff,#5d81ff) 0 0 / 200% 100%;
  mask:linear-gradient(#fff 0 0) content-box,linear-gradient(#fff 0 0); mask-composite:exclude }
@media (prefers-reduced-motion:no-preference) {
  .working::before { animation:flow 4s linear infinite }
  .click::after { animation:ripple .85s ease-out 2 }
  .scan { position:absolute; inset:0; background:linear-gradient(transparent 80%,#409dff14 98%,#31cde580 100%);
    animation:sweep 1.1s ease-in-out both }
}
@keyframes sweep { from { transform:translateY(-100%) } 75% { opacity:1 } to { transform:translateY(2%); opacity:0 } }
@keyframes flow { to { background-position:200% 0 } }
.frame { position:relative; width:min(100cqw, calc(100cqh * var(--ratio))); pointer-events:none; overflow:hidden }
img { display:block; width:100% }
.marker { position:absolute; outline:2px solid #526aff; outline-offset:3px; border-radius:6px; background:#6484ff16;
  box-shadow:0 0 0 5px #ffffffbf,0 0 0 8px #6087ff30,0 0 22px #5578ff61; animation:focus-in .34s ease-out }
.click::after { content:''; position:absolute; left:50%; top:50%; width:20px; height:20px; margin:-10px;
  border-radius:50%; border:2px solid #506fff; opacity:0 }
.pointer { position:absolute; left:50%; top:50%; color:white; filter:drop-shadow(0 2px 3px #0f246353); animation:point .45s ease-out }
.pointer svg { display:block; width:26px; height:26px; margin:-4px; fill:#4e64fa; stroke-width:1.6 }
.pointer b { display:block; width:fit-content; margin:-3px 0 0 16px; padding:3px 8px; font-size:11px;
  line-height:15px; border-radius:3px 10px 10px; background:linear-gradient(115deg,#465cf5,#8159e8) }
@keyframes focus-in { from { transform:scale(1.08); opacity:.25 } }
@keyframes ripple { from { transform:scale(.4); opacity:1 } to { transform:scale(3); opacity:0 } }
@keyframes point { from { transform:translate(14px,14px) } 65% { transform:scale(.8) } }
article { overflow:auto; width:min(100%,800px); max-height:100%; padding:36px; overflow-wrap:anywhere }
article p { white-space:pre-wrap; line-height:1.8; font-size:15px; color:var(--secondary) }
.placeholder { max-width:75%; display:grid; gap:12px; justify-items:center }
.placeholder svg { width:32px; height:32px; color:var(--muted) }
.placeholder strong { max-width:100% }
</style>
