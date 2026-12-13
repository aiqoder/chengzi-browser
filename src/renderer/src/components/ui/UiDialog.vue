<script lang="ts">
let lockCount = 0
let bodyOverflow = ''
const openedStack: number[] = []
let nextUid = 0

function allocateUid(): number {
  nextUid += 1
  return nextUid
}

function lockScroll(): void {
  if (lockCount === 0) {
    bodyOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
  }
  lockCount += 1
}

function unlockScroll(): void {
  lockCount = Math.max(0, lockCount - 1)
  if (lockCount === 0) document.body.style.overflow = bodyOverflow
}
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'

const props = withDefaults(
  defineProps<{
    show: boolean
    title?: string
    width?: string
    maskClosable?: boolean
    closeOnEsc?: boolean
    closable?: boolean
  }>(),
  {
    title: '',
    width: '480px',
    maskClosable: true,
    closeOnEsc: true,
    closable: true
  }
)

const emit = defineEmits<{
  'update:show': [value: boolean]
}>()

defineOptions({ inheritAttrs: false })

const panelRef = ref<HTMLElement | null>(null)
const layer = ref(1000)
const uid = allocateUid()
const titleId = `ec-dialog-title-${uid}`
let held = false

const hasTitle = computed(() => props.title.trim().length > 0)
const panelStyle = computed(() => ({
  width: `min(${props.width}, calc(100% - 2rem))`
}))

function requestClose(): void {
  emit('update:show', false)
}

function onBackdrop(): void {
  if (!props.maskClosable) return
  requestClose()
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !props.closeOnEsc) return
  if (openedStack[openedStack.length - 1] !== uid) return
  event.preventDefault()
  event.stopPropagation()
  requestClose()
}

function acquire(): void {
  if (held) return
  held = true
  lockScroll()
  openedStack.push(uid)
  layer.value = 1000 + openedStack.length - 1
  window.addEventListener('keydown', onKeydown)
}

function release(): void {
  if (!held) return
  held = false
  unlockScroll()
  const index = openedStack.lastIndexOf(uid)
  if (index >= 0) openedStack.splice(index, 1)
  window.removeEventListener('keydown', onKeydown)
}

async function focusPanel(): Promise<void> {
  await nextTick()
  const panel = panelRef.value
  if (!panel || panel.contains(document.activeElement)) return
  // 面板里有标记 autofocus 的输入框时，优先聚焦它方便直接输入。
  const target = panel.querySelector<HTMLElement>('[autofocus]')
  if (target) {
    target.focus()
    if (target instanceof HTMLInputElement) target.select()
    return
  }
  panel.focus()
}

watch(
  () => props.show,
  (show) => {
    if (show) {
      acquire()
      void focusPanel()
      return
    }
    release()
  },
  { immediate: true }
)

onBeforeUnmount(release)
</script>

<template>
  <Teleport to="body">
    <div v-if="show" class="overlay window-no-drag" :style="{ zIndex: layer }" v-bind="$attrs">
      <div class="backdrop" @click="onBackdrop" />
      <div
        ref="panelRef"
        class="panel ec-stage"
        role="dialog"
        aria-modal="true"
        tabindex="-1"
        :style="panelStyle"
        :aria-labelledby="hasTitle ? titleId : undefined"
        :aria-label="hasTitle ? undefined : '对话框'"
        @click.stop
      >
        <header v-if="hasTitle" class="head">
          <h3 :id="titleId" class="title">{{ title }}</h3>
          <!-- 标题右侧的附加操作（页签、切换器等），紧随标题，关闭按钮单独靠右 -->
          <slot name="head-extra" />
          <button
            v-if="closable"
            type="button"
            class="close"
            aria-label="关闭"
            title="关闭（Esc）"
            @click="requestClose"
          >
            ×
          </button>
        </header>
        <div class="body" :class="{ bare: !hasTitle }">
          <slot />
        </div>
        <footer v-if="$slots.footer" class="foot">
          <slot name="footer" />
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.overlay {
  position: fixed;
  inset: 0;
  display: grid;
  place-items: center;
  /*
   * 页面里的 window-drag 是窗口拖拽区，系统会优先拿走落在区域内的鼠标事件。
   * 弹窗盖在拖拽区上时必须显式声明 no-drag，否则整个弹窗（输入框、按钮、×）
   * 看起来正常但点不动。
   */
  -webkit-app-region: no-drag;
}

.backdrop {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.45);
}

.panel {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  max-height: min(80vh, calc(100vh - 2rem));
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--bg-elevated);
  box-shadow: var(--shadow);
  overflow: hidden;
  outline: none;
}

.head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  padding: 14px 16px 0;
}

.title {
  flex: 0 1 auto;
  min-width: 0;
  margin: 0;
  color: var(--text);
  font-size: var(--ec-text-title);
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.close {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  margin-left: auto;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-muted);
  font-size: var(--ec-text-title);
  line-height: 1;
  cursor: pointer;
}

.close:hover {
  background: var(--surface-hover);
  color: var(--text);
}

.body {
  flex: 1 1 auto;
  min-height: 0;
  /*
   * 内容区是滚动容器，会裁掉超出边界的内容。弹窗内的下拉建议、菜单等浮层
   * 不要写 position:absolute，统一用 components/ui/UiPopover.vue（Teleport 到
   * body + fixed 定位），否则浮层底部会被弹窗边缘切掉。
   */
  overflow: auto;
  padding: 12px 16px 16px;
  color: var(--text);
  font-size: var(--ec-text-body);
  line-height: 1.57;
}

.body.bare {
  padding-top: 16px;
}

.foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-shrink: 0;
  padding: 0 16px 16px;
}
</style>
