<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue'
import { LockKeyhole } from 'lucide-vue-next'
import type { Tab } from '../../../shared/types'
import { api } from '@/stores/browser'

const props = defineProps<{ tab: Tab }>()
defineEmits<{ chat: [] }>()
const preview = ref<{ image?: string; text?: string }>({})
let stopped = false
let timer: number | undefined
watch(() => props.tab.url, () => { preview.value = {} })

// Only sample a selected task page. Never forward input to the native view.
async function update() {
  const { id, url } = props.tab
  if (url && !document.hidden) {
    const result = await api.taskPreview(id).catch(() => undefined)
    if (!stopped && props.tab.url === url && result) preview.value = result
  }
  if (!stopped) timer = window.setTimeout(update, preview.value.image ? 1000 : 2000)
}
onUnmounted(() => { stopped = true; clearTimeout(timer) })
void update()
</script>

<template>
  <section class="locked-page" aria-label="AI 操作中的只读页面">
    <div class="row banner">
      <LockKeyhole />AI 正在操作此页，任务结束后自动解锁
      <button @click="$emit('chat')">返回聊天</button>
    </div>
    <img v-if="preview.image" :src="preview.image" alt="任务页面只读预览" draggable="false">
    <article v-else-if="preview.text">
      <small>只读预览</small>
      <h2>{{ tab.title }}</h2>
      <p>{{ preview.text }}</p>
    </article>
    <div v-else class="placeholder">
      <LockKeyhole /><strong class="clip">{{ tab.title }}</strong>
      <span class="muted">{{ tab.error || '此页已锁定，你可以继续浏览其他标签。' }}</span>
    </div>
  </section>
</template>

<style scoped>
.locked-page { display:grid; grid-template-rows:auto minmax(0,1fr); height:100%; background:var(--canvas) }
.banner { background:var(--tint); padding:10px; justify-content:center; font-size:13px }
.banner svg,.banner button { color:var(--accent) }
.banner button { margin-left:12px; font-weight:550 }
.banner button:hover { text-decoration:underline }
img { width:100%; height:100%; object-fit:contain; object-position:top; pointer-events:none }
article { overflow:auto; width:min(100%,800px); margin-inline:auto; padding:36px; overflow-wrap:anywhere }
article p { white-space:pre-wrap; line-height:1.8; font-size:15px; color:var(--secondary) }
.placeholder { place-self:center; max-width:75%; display:grid; gap:12px; justify-items:center }
.placeholder svg { width:32px; height:32px; color:var(--muted) }
.placeholder strong { max-width:100% }
</style>
