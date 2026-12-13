<script setup lang="ts">
// 单个图标：形状固定，尺寸交给 class / width，颜色跟随 currentColor。
// 需要更粗或更细的线条时传 strokeWidth 覆盖默认值。
withDefaults(defineProps<{ strokeWidth?: number | string }>(), {
  strokeWidth: 1.2
})
// 尺寸 / class 等透传属性直接落到内部 svg 上，避免多包一层标签。
defineOptions({ inheritAttrs: false })
</script>

<template>
  <svg
    v-bind="$attrs"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    :stroke-width="strokeWidth"
    aria-hidden="true"
  >
    <path d="M2.6 5.4h10.8l-.8 8.2h-9.2l-.8-8.2Z" stroke-linejoin="round" />
    <path d="M5.4 5.4V4a2.6 2.6 0 0 1 5.2 0v1.4" stroke-linecap="round" />
  </svg>
</template>
