<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

/**
 * 全局悬停提示层。
 *
 * 图标按钮靠悬停提示告诉用户“这是干什么的”，原生 title 出得太慢、样式也跟主题不搭。
 * 这里用事件委托接管全应用的 title / data-tip / aria-label：
 * - 鼠标移入 -> 160ms 后浮出，位置跟随元素，贴边自动翻转、水平收进视口；
 * - 为免原生提示和自绘提示同时出现，展示时临时摘掉 title，移出后原样恢复；
 * - 键盘 Tab 聚焦时同样给出提示，不影响读屏（aria-label 保留）。
 */
const SHOW_DELAY = 160
const GAP = 8
const EDGE = 8

const text = ref('')
const visible = ref(false)
const ready = ref(false)
const below = ref(false)
const tipRef = ref<HTMLElement | null>(null)
const pos = ref({ left: 0, top: 0 })
const arrowX = ref(0)

let anchor: HTMLElement | null = null
let pending: HTMLElement | null = null
let showTimer: ReturnType<typeof setTimeout> | null = null
let suppressed: { el: HTMLElement; title: string } | null = null

function readTip(el: HTMLElement): string {
  const dataTip = el.dataset.tip?.trim()
  if (dataTip) return dataTip
  const title = el.getAttribute('title')?.trim()
  if (title) return title
  if (el.matches('button, a, [role="button"], [role="menuitem"], [role="switch"]')) {
    return el.getAttribute('aria-label')?.trim() || ''
  }
  return ''
}

function findAnchor(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null
  if (target.closest('.ec-tooltip')) return null
  const el = target.closest<HTMLElement>('[data-tip], [title], [aria-label]')
  if (!el) return null
  return readTip(el) ? el : null
}

function suppressNative(el: HTMLElement): void {
  const title = el.getAttribute('title')
  if (!title) return
  suppressed = { el, title }
  el.removeAttribute('title')
}

function restoreNative(): void {
  if (!suppressed) return
  const { el, title } = suppressed
  suppressed = null
  // 期间如果组件自己又写了新 title，以新值为准，不覆盖。
  if (el.isConnected && !el.hasAttribute('title')) el.setAttribute('title', title)
}

function clearShowTimer(): void {
  if (showTimer) {
    clearTimeout(showTimer)
    showTimer = null
  }
  pending = null
}

function hideNow(): void {
  clearShowTimer()
  visible.value = false
  ready.value = false
  below.value = false
  anchor = null
  text.value = ''
  restoreNative()
}

function layout(): void {
  const el = anchor
  const tip = tipRef.value
  if (!el || !tip) return
  const rect = el.getBoundingClientRect()
  const width = tip.offsetWidth
  const height = tip.offsetHeight
  const viewportW = window.innerWidth
  const viewportH = window.innerHeight

  let top = rect.top - height - GAP
  below.value = false
  if (top < EDGE) {
    top = rect.bottom + GAP
    below.value = true
  }
  if (top + height > viewportH - EDGE) top = Math.max(EDGE, viewportH - height - EDGE)

  let left = rect.left + rect.width / 2 - width / 2
  left = Math.min(Math.max(EDGE, left), Math.max(EDGE, viewportW - width - EDGE))

  // 提示框被视口挤偏时，箭头仍指向元素中心，而不是死板地待在框正中。
  const center = rect.left + rect.width / 2
  const inset = Math.min(12, width / 2)
  arrowX.value = Math.min(Math.max(center - left, inset), Math.max(inset, width - inset))

  pos.value = { left, top }
  ready.value = true
}

async function showFor(el: HTMLElement): Promise<void> {
  const value = readTip(el)
  if (!value) return
  if (anchor && anchor !== el) restoreNative()
  anchor = el
  text.value = value
  suppressNative(el)
  visible.value = true
  ready.value = false
  below.value = false
  await nextTick()
  layout()
}

function scheduleShow(el: HTMLElement): void {
  if (pending === el && showTimer) return
  clearShowTimer()
  pending = el
  showTimer = setTimeout(() => {
    showTimer = null
    pending = null
    if (el.isConnected) void showFor(el)
  }, SHOW_DELAY)
}

function onPointerOver(event: PointerEvent): void {
  if (anchor && !anchor.isConnected) hideNow()
  const el = findAnchor(event.target)
  if (!el) return
  if (el === anchor || el === pending) return
  // 换一个目标时先收掉上一个，避免提示内容短暂串台。
  if (anchor) hideNow()
  scheduleShow(el)
}

function onPointerOut(event: PointerEvent): void {
  const related = event.relatedTarget
  if (anchor) {
    if (related instanceof Node && anchor.contains(related)) return
    hideNow()
    return
  }
  // 提示还在延迟里，指针就离开了：取消这次展示，避免“手已经移走还弹提示”。
  if (showTimer) {
    const el = findAnchor(event.target)
    if (el && !(related instanceof Node && el.contains(related))) clearShowTimer()
  }
}

function onFocusIn(event: FocusEvent): void {
  const el = findAnchor(event.target)
  if (!el) return
  // 只有键盘触发的 focus（:focus-visible）才提示；鼠标点一下按钮不该弹出提示并一直挂着。
  if (!el.matches('button, a, [role="button"], [role="menuitem"], [role="switch"]')) return
  if (!el.matches(':focus-visible')) return
  showFor(el)
}

function onFocusOut(): void {
  hideNow()
}

function onGlobalLeave(): void {
  hideNow()
}

onMounted(() => {
  document.addEventListener('pointerover', onPointerOver, true)
  document.addEventListener('pointerout', onPointerOut, true)
  document.addEventListener('pointerdown', hideNow, true)
  document.addEventListener('focusin', onFocusIn, true)
  document.addEventListener('focusout', onFocusOut, true)
  document.addEventListener('keydown', onKeydown, true)
  document.addEventListener('scroll', hideNow, true)
  window.addEventListener('blur', onGlobalLeave)
  window.addEventListener('resize', hideNow)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerover', onPointerOver, true)
  document.removeEventListener('pointerout', onPointerOut, true)
  document.removeEventListener('pointerdown', hideNow, true)
  document.removeEventListener('focusin', onFocusIn, true)
  document.removeEventListener('focusout', onFocusOut, true)
  document.removeEventListener('keydown', onKeydown, true)
  document.removeEventListener('scroll', hideNow, true)
  window.removeEventListener('blur', onGlobalLeave)
  window.removeEventListener('resize', hideNow)
  clearShowTimer()
  restoreNative()
})

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') hideNow()
}
</script>

<template>
  <Teleport to="body">
    <div
      v-show="visible"
      ref="tipRef"
      class="ec-tooltip window-no-drag"
      :class="{ 'is-ready': ready, 'is-below': below }"
      :style="{
        left: `${pos.left}px`,
        top: `${pos.top}px`,
        '--ec-tip-arrow-x': `${arrowX}px`
      }"
      role="tooltip"
      aria-hidden="true"
    >
      {{ text }}
    </div>
  </Teleport>
</template>

<style scoped>
.ec-tooltip {
  position: fixed;
  z-index: 99999;
  max-width: 320px;
  padding: 5px 8px;
  border: 1px solid var(--ec-border);
  border-radius: 7px;
  background: color-mix(in srgb, var(--ec-canvas-subtle) 92%, transparent);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.28);
  color: var(--ec-fg);
  font-size: var(--ec-text-meta, 12px);
  line-height: 1.4;
  letter-spacing: 0.01em;
  white-space: normal;
  overflow-wrap: anywhere;
  text-align: left;
  pointer-events: none;
  opacity: 0;
  transform: translateY(2px);
  transition:
    opacity 0.12s ease-out,
    transform 0.12s ease-out;
}

.ec-tooltip.is-ready {
  opacity: 1;
  transform: translateY(0);
}

/* 指向元素的小三角：旋转的方块，只保留外侧两道边，和提示框底色、描边连成一体。 */
.ec-tooltip::after {
  content: '';
  position: absolute;
  bottom: -5px;
  left: var(--ec-tip-arrow-x, 50%);
  width: 8px;
  height: 8px;
  background: inherit;
  border-right: 1px solid var(--ec-border);
  border-bottom: 1px solid var(--ec-border);
  border-radius: 1px;
  transform: translateX(-50%) rotate(45deg);
  pointer-events: none;
}

.ec-tooltip.is-below::after {
  top: -5px;
  bottom: auto;
  border-right: 0;
  border-bottom: 0;
  border-top: 1px solid var(--ec-border);
  border-left: 1px solid var(--ec-border);
}

.ec-tooltip.is-below {
  transform: translateY(-2px);
}

.ec-tooltip.is-below.is-ready {
  transform: translateY(0);
}

@media (prefers-reduced-motion: reduce) {
  .ec-tooltip {
    transition: none;
  }
}
</style>
