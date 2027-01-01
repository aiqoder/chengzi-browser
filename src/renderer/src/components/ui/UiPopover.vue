<script setup lang="ts">
/**
 * 锚定浮层：所有会“挂在输入框 / 按钮下面”的浮层（下拉建议、菜单面板…）统一走这里。
 *
 * 为什么必须用它：弹窗（UiDialog）的内容区是 `overflow: auto` 的滚动容器，
 * 直接在里面写 `position: absolute` 的浮层会被滚动区裁掉（模型名称建议列表被弹窗
 * 盖住就是这么来的）。本组件把内容 Teleport 到 body 上用 fixed 定位，命中滚动容器
 * 也照样完整显示，并自动处理向上翻转、视口内贴边。
 */
import { computed, ref, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useAnchoredPop } from './useAnchoredPop'

const props = withDefaults(
  defineProps<{
    /** 是否展开 */
    open: boolean
    /** 锚点元素，浮层贴着它的下沿/上沿定位 */
    anchor: HTMLElement | null
    /** 浮层宽度是否跟随锚点（输入框建议列表一般开启） */
    matchWidth?: boolean
    /** 按内容收窄，不把 minWidth 拉成锚点整行（二级菜单） */
    compact?: boolean
    maxHeight?: number
    maxWidth?: number
    zIndex?: number
    /** 与锚点的间距 */
    gap?: number
    /** 点击浮层和锚点之外的位置时自动收起 */
    autoClose?: boolean
  }>(),
  {
    matchWidth: false,
    compact: false,
    maxHeight: 280,
    maxWidth: 320,
    zIndex: 4000,
    gap: 6,
    autoClose: true
  }
)

const emit = defineEmits<{
  'update:open': [value: boolean]
}>()

const popRef = ref<HTMLElement | null>(null)

const openRef = computed({
  get: () => props.open,
  set: (value: boolean) => emit('update:open', value)
})
const owner = computed(() => props.anchor?.ownerDocument ?? document)
const anchorRef = computed<HTMLElement | null>(() => props.anchor)

const { style: popStyle, prepare } = useAnchoredPop(
  openRef,
  anchorRef,
  popRef,
  () => props.matchWidth,
  {
    maxHeight: props.maxHeight,
    maxWidth: props.maxWidth,
    zIndex: props.zIndex,
    gap: props.gap,
    compact: props.compact
  }
)

// 展开前先算好位置，避免首帧出现在左上角再跳过去。
watch(
  () => props.open,
  (value) => {
    if (value) prepare()
  },
  { flush: 'pre' }
)

useEventListener(
  owner,
  'pointerdown',
  (event: PointerEvent) => {
    if (!props.open || !props.autoClose) return
    const target = event.target as Node | null
    if (!target) return
    if (anchorRef.value?.contains(target)) return
    if (popRef.value?.contains(target)) return
    // 嵌套二级弹窗 Teleport 到 body，点击子层时不要关掉父层。
    const el = target instanceof Element ? target : target.parentElement
    const hit = el?.closest('.ui-popover')
    if (hit && popRef.value) {
      const stack = [...owner.value.querySelectorAll('.ui-popover')]
      if (stack.indexOf(hit) > stack.indexOf(popRef.value)) return
    }
    emit('update:open', false)
  },
  true
)

defineExpose({ popRef })
</script>

<template>
  <Teleport :to="owner.body">
    <div v-if="open" ref="popRef" class="ui-popover" :style="popStyle" @pointerdown.stop>
      <slot />
    </div>
  </Teleport>
</template>

<style scoped>
.ui-popover {
  box-sizing: border-box;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-elevated);
  box-shadow: var(--shadow);
  color: var(--text);
  -webkit-app-region: no-drag;
}
</style>
