<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { useElementSize, useResizeObserver } from '@vueuse/core'
import { LockKeyhole, MessageCircle, MousePointer2 } from 'lucide-vue-next'
import type { Tab } from '../../../shared/types'
import { api } from '@/stores/browser'
import AgentStatus from './AgentStatus.vue'
import MeteorShower from './MeteorShower.vue'

const props = defineProps<{ tab: Tab }>()
defineEmits<{ chat: [] }>()
const preview = ref<{ image?: string; text?: string }>({})
const viewport = ref<HTMLElement>()
const frame = ref<HTMLElement>()
const frameSize = useElementSize(frame)
const ratio = ref(1)
const activity = computed(() => props.tab.activity)
// done 只是单步完成，下一步开始前仍由同一任务持有页面。
const operating = computed(() => props.tab.url && !props.tab.error &&
  (activity.value?.status === 'running' || activity.value?.status === 'done'))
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
  return {
    nearBottom: y + height > .8,
    // 以截图中心为原点，判断目标到提示文字的距离，兼容手机预览的留白。
    nearCenter: Math.max(x - .5, .5 - x - width) * frameSize.width.value < 150 &&
      Math.max(y - .5, .5 - y - height) * frameSize.height.value < 40,
    style: { left: x * 100 + '%', top: y * 100 + '%', width: width * 100 + '%', height: height * 100 + '%' }
  }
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
  const { id, url, documentId } = props.tab
  if (!url || props.tab.error) return
  pending = true
  const result = await api.taskPreview(id).catch(() => undefined)
  pending = false
  if (stopped) return
  if (props.tab.url === url && props.tab.documentId === documentId && !props.tab.error) {
    misses = result?.image ? 0 : misses + 1
    // 短暂丢帧时保留当前文档的画面，连续失败才退回正文或占位提示。
    if (result?.image || !preview.value.image || misses > 2) preview.value = result ?? {}
  }
  const interval = misses > 2 ? 1500 : activity.value?.status === 'running' || misses ? 200 : 650
  timer = window.setTimeout(update, refresh ? 0 : interval)
  refresh = false
}
const page = [() => props.tab.url, () => props.tab.documentId, () => props.tab.error]
watch(page, () => {
  preview.value = {}
  misses = 0
})
watch([...page, () => activity.value?.id, () => activity.value?.status,
  () => !!activity.value?.target], update, { immediate: true, flush: 'post' })
// 侧栏开合后网页会重排，收起旧坐标，等主进程更新视口后立即取帧。
let resizeTimer: number | undefined
let measured = false
useResizeObserver(viewport, () => {
  if (!measured) { measured = true; return }
  if (!preview.value.image) return
  recent.value = false
  clearTimeout(resizeTimer)
  resizeTimer = window.setTimeout(update, 80)
})
document.addEventListener('visibilitychange', update)
onUnmounted(() => {
  stopped = true
  clearTimeout(timer)
  clearTimeout(resizeTimer)
  document.removeEventListener('visibilitychange', update)
})
</script>

<template>
  <section ref="viewport" class="locked-page" aria-label="AI 操作中的只读页面">
    <div v-if="preview.image" ref="frame" class="frame" :style="{ '--ratio': ratio }">
      <img :src="preview.image" alt="任务页面只读预览" draggable="false" @load="fit">
      <div v-if="marker" :key="activity?.id" class="marker" :class="{ click: activity?.effect === 'click' }" :style="marker.style" aria-hidden="true">
        <MousePointer2 class="pointer" />
      </div>
    </div>
    <article v-else-if="preview.text">
      <small>正文预览</small>
      <h2>{{ tab.title }}</h2>
      <p>{{ preview.text }}</p>
    </article>
    <div v-else-if="!operating" class="placeholder">
      <LockKeyhole /><strong class="clip">{{ tab.title }}</strong>
      <span class="muted">{{ tab.error || (tab.url ? '正在获取页面画面…' : '任务结束后自动解锁') }}</span>
    </div>
    <MeteorShower v-if="operating" :avoid-center="!!preview.image && marker?.nearCenter" />
    <div class="row banner" :class="{ above: preview.image && marker?.nearBottom }">
      <span class="row privacy"><LockKeyhole />只读预览</span>
      <AgentStatus :activity="activity" />
      <button class="row" @click="$emit('chat')"><MessageCircle />返回聊天</button>
    </div>
  </section>
</template>

<style scoped>
/* 状态条浮在预览上，避免占用高度后整张截图等比缩小。 */
.locked-page { container-type:size; position:relative; display:grid; place-items:center; height:100%; overflow:hidden; background:var(--paper) }
.banner { position:absolute; bottom:16px; max-width:min(560px,100% - 24px); white-space:nowrap; gap:12px;
  padding:6px 6px 6px 14px; border:1px solid var(--edge); border-radius:24px; font-size:12px;
  background:var(--paper); box-shadow:0 2px 10px #0001 }
.banner.above { bottom:auto; top:16px }
.privacy,.banner button { flex:none; gap:5px }
.privacy { color:var(--secondary); border-right:1px solid var(--edge); padding-right:12px }
.banner button { padding:7px 12px; border-radius:16px; background:var(--tint); color:var(--accent); font-weight:550 }
.banner button:hover { background:var(--solid); color:var(--ec-on-accent) }
.banner svg { width:14px; height:14px }
.frame { position:relative; width:min(100cqw, calc(100cqh * var(--ratio))); pointer-events:none; overflow:hidden }
img { display:block; width:100% }
.marker { position:absolute; outline:2px solid var(--accent); outline-offset:2px; border-radius:6px;
  box-shadow:0 0 0 2px #ffffffbf,0 0 0 5px #ffffff80; animation:focus-in .18s ease-out }
.click::after { content:''; position:absolute; left:50%; top:50%; width:20px; height:20px; margin:-10px;
  border-radius:50%; border:2px solid var(--accent); opacity:0 }
@media (prefers-reduced-motion:no-preference) {
  .click::after { animation:ripple .6s ease-out }
}
.pointer { position:absolute; left:50%; top:50%; width:23px; height:23px; margin:-4px; color:white;
  fill:var(--accent); stroke-width:1.6; filter:drop-shadow(0 1px 2px #0005) }
@keyframes focus-in { from { opacity:0 } }
@keyframes ripple { from { transform:scale(.5); opacity:1 } to { transform:scale(2); opacity:0 } }
article { overflow:auto; width:min(100%,800px); max-height:100%; padding:36px 36px 80px; overflow-wrap:anywhere }
article p { white-space:pre-wrap; line-height:1.8; font-size:15px; color:var(--secondary) }
.placeholder { max-width:75%; display:grid; gap:12px; justify-items:center }
.placeholder svg { width:32px; height:32px; color:var(--muted) }
.placeholder strong { max-width:100% }
</style>
