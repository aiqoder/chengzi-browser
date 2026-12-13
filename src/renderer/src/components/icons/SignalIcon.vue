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
    stroke-linecap="round"
    aria-hidden="true"
  >
    <path d="M4.6 9.6a10 10 0 0 1 14.8 0" />
    <path d="M7.4 12.6a6 6 0 0 1 9.2 0" />
    <path d="M10 15.5a2.8 2.8 0 0 1 4 0" />
    <circle cx="12" cy="18.5" r="1.15" fill="currentColor" stroke="none" />
  </svg>
</template>
