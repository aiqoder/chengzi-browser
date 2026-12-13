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
    <path d="M13.5 8a5.5 5.5 0 0 1-9.4 3.9M2.5 8a5.5 5.5 0 0 1 9.4-3.9" stroke-linecap="round" />
    <path d="M13.6 3.2v3.1H10.5M2.4 12.8V9.7h3.1" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
</template>
