<script setup lang="ts">
// 单个图标：形状固定，尺寸交给 class / width，颜色跟随 currentColor。
// 需要更粗或更细的线条时传 strokeWidth 覆盖默认值。
withDefaults(defineProps<{ strokeWidth?: number | string }>(), {
  strokeWidth: 1.3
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
    <path
      d="M10.6 7.2 6.4 11.4a2.5 2.5 0 0 1-3.5-3.5l5-5a1.8 1.8 0 0 1 2.5 2.5l-5 5a.9.9 0 0 1-1.3-1.3l4.3-4.3"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
</template>
