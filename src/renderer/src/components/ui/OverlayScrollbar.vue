<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'

/**
 * 浮在内容上的滚动条：鼠标移入滚动区才出现，离开即隐藏，
 * 并且不占滚动容器的宽度（原生滚动条会被隐藏，靠这一层画）。
 *
 * 用法：放在滚动容器的「相对定位父级」里，把滚动元素传进来，
 * 同时给滚动元素加 `[scrollbar-width:none] [&::-webkit-scrollbar]:hidden`。
 */
const props = defineProps<{
  target?: HTMLElement | null
}>()

const hover = ref(false)
const overlayHover = ref(false)
const dragging = ref(false)
const trackHeight = ref(0)
const thumbHeight = ref(0)
const thumbTop = ref(0)

const scrollable = computed(() => thumbHeight.value > 0 && trackHeight.value > 0)
const visible = computed(
  () => scrollable.value && (hover.value || overlayHover.value || dragging.value)
)

const thumbStyle = computed(() => ({
  height: `${thumbHeight.value}px`,
  top: `${thumbTop.value}px`
}))

let frame = 0

/** 只在下一帧算一次，流式输出时滚动事件很密。 */
function scheduleUpdate(): void {
  if (frame) return
  frame = requestAnimationFrame(() => {
    frame = 0
    update()
  })
}

function update(): void {
  const el = props.target
  if (!el) {
    thumbHeight.value = 0
    return
  }
  // 以浏览器真实的 :hover 为准：列表重排/重挂载后指针没移动时，pointerenter
  // 不会再来一次，只看事件会把「明明停在列表里」判成没悬停。
  if (!dragging.value && !overlayHover.value) hover.value = el.matches(':hover')
  const viewport = el.clientHeight
  const content = el.scrollHeight
  trackHeight.value = viewport
  if (content <= viewport + 1) {
    thumbHeight.value = 0
    return
  }
  const height = Math.max(28, Math.round((viewport / content) * viewport))
  thumbHeight.value = Math.min(height, viewport)
  const maxScroll = content - viewport
  const maxTop = Math.max(1, viewport - thumbHeight.value)
  thumbTop.value = maxScroll > 0 ? Math.min(maxTop, (el.scrollTop / maxScroll) * maxTop) : 0
}

let detach: (() => void) | null = null

function attach(el: HTMLElement | null | undefined): void {
  detach?.()
  detach = null
  if (!el) return

  const onEnter = (): void => {
    hover.value = true
    scheduleUpdate()
  }
  const onLeave = (): void => {
    hover.value = false
  }
  // 列表内容变化、侧栏重挂载后指针可能就停在元素里但不会再触发 pointerenter，
  // 这里用移动事件和真实 :hover 状态兜底，避免滚动条“该出现却不出现”。
  const onMove = (): void => {
    if (!hover.value && !dragging.value) {
      hover.value = true
      scheduleUpdate()
    }
  }

  el.addEventListener('pointerenter', onEnter)
  el.addEventListener('pointerleave', onLeave)
  el.addEventListener('pointermove', onMove, { passive: true })
  el.addEventListener('scroll', scheduleUpdate, { passive: true })

  const observer = new ResizeObserver(scheduleUpdate)
  observer.observe(el)
  // 流式输出时高度变的是内容，不是容器，得把内容根节点也观察上。
  const content = el.firstElementChild
  if (content) observer.observe(content)

  // 组件重建时指针往往已经在元素上：直接按真实 hover 状态恢复，别等下一次移动。
  hover.value = el.matches(':hover')
  scheduleUpdate()

  detach = () => {
    el.removeEventListener('pointerenter', onEnter)
    el.removeEventListener('pointerleave', onLeave)
    el.removeEventListener('pointermove', onMove)
    el.removeEventListener('scroll', scheduleUpdate)
    observer.disconnect()
  }
}

watch(
  () => props.target,
  (el) => attach(el),
  { immediate: true }
)

onBeforeUnmount(() => {
  detach?.()
  if (frame) cancelAnimationFrame(frame)
})

let dragStartY = 0
let dragStartTop = 0

function onThumbDown(event: PointerEvent): void {
  const el = props.target
  if (!el) return
  event.preventDefault()
  dragging.value = true
  dragStartY = event.clientY
  dragStartTop = el.scrollTop
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}

function onThumbMove(event: PointerEvent): void {
  if (!dragging.value) return
  const el = props.target
  if (!el) return
  const maxScroll = el.scrollHeight - el.clientHeight
  const maxTop = Math.max(1, trackHeight.value - thumbHeight.value)
  el.scrollTop = dragStartTop + ((event.clientY - dragStartY) * maxScroll) / maxTop
  scheduleUpdate()
}

function onThumbUp(event: PointerEvent): void {
  if (!dragging.value) return
  dragging.value = false
  const node = event.currentTarget as HTMLElement | null
  if (node?.hasPointerCapture(event.pointerId)) node.releasePointerCapture(event.pointerId)
  scheduleUpdate()
}
</script>

<template>
  <div
    v-show="visible"
    class="scroll-overlay"
    aria-hidden="true"
    @pointerenter="overlayHover = true"
    @pointerleave="overlayHover = false"
  >
    <div
      class="scroll-thumb"
      :class="{ 'is-dragging': dragging }"
      :style="thumbStyle"
      @pointerdown="onThumbDown"
      @pointermove="onThumbMove"
      @pointerup="onThumbUp"
      @pointercancel="onThumbUp"
    />
  </div>
</template>

<style scoped>
.scroll-overlay {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 3;
  width: 10px;
  pointer-events: none;
}

.scroll-thumb {
  position: absolute;
  right: 2px;
  width: 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--ec-fg) 18%, transparent);
  pointer-events: auto;
  cursor: grab;
  transition: background 0.14s ease;
}

.scroll-thumb:hover,
.scroll-thumb.is-dragging {
  background: color-mix(in srgb, var(--ec-fg) 32%, transparent);
}

.scroll-thumb.is-dragging {
  cursor: grabbing;
}
</style>
