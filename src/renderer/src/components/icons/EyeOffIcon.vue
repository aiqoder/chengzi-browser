<script setup lang="ts">
// 单个图标：形状固定，尺寸交给 class / width，颜色跟随 currentColor。
// 需要更粗或更细的线条时传 strokeWidth 覆盖默认值。
withDefaults(defineProps<{ strokeWidth?: number | string }>(), {
  strokeWidth: 2
})
// 尺寸 / class 等透传属性直接落到内部 svg 上，避免多包一层标签。
defineOptions({ inheritAttrs: false })
</script>

<template>
  <svg
    v-bind="$attrs"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    :stroke-width="strokeWidth"
    aria-hidden="true"
  >
    <path d="M3 3l18 18" />
    <path d="M10.6 6.2A9.9 9.9 0 0112 6c4 0 7.4 2.6 9 6-1.2 2.5-3 4.3-5.3 5.2" />
    <path d="M6.3 8.1C4.6 9.2 3.3 10.7 3 12c1.6 3.4 5 6 9 6 1.4 0 2.7-.3 3.8-.9" />
  </svg>
</template>
