<script setup lang="ts">
// 单个图标：形状固定，尺寸交给 class / width，颜色跟随 currentColor。
// 需要更粗或更细的线条时传 strokeWidth 覆盖默认值。
withDefaults(defineProps<{ strokeWidth?: number | string }>(), {
  strokeWidth: 1.4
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
    <path d="M8 10.4V3.3M5.2 6.1 8 3.3l2.8 2.8" stroke-linecap="round" stroke-linejoin="round" />
    <path d="M3.1 9.7v2.3a.9.9 0 0 0 .9.9h8a.9.9 0 0 0 .9-.9v-2.3" stroke-linecap="round" />
  </svg>
</template>
