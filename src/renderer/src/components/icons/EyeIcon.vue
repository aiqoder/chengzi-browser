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
    <path d="M2.5 12c1.6-3.4 5-6 9.5-6s7.9 2.6 9.5 6c-1.6 3.4-5 6-9.5 6S4.1 15.4 2.5 12z" />
    <circle cx="12" cy="12" r="2.6" />
  </svg>
</template>
