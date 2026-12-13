<script setup lang="ts">
// 详情面板「提到独立窗口 / 收回」图标：方框 + 向外的箭头。
withDefaults(defineProps<{ strokeWidth?: number | string }>(), {
  strokeWidth: 2
})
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
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <rect x="4" y="9" width="11" height="11" rx="2.5" />
    <path d="M13 4h7v7" />
    <path d="M20 4l-8 8" />
  </svg>
</template>
