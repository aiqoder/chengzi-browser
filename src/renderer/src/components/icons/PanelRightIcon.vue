<script setup lang="ts">
// 右侧停靠面板的开合按钮图标：一个带右栏的方框。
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
    aria-hidden="true"
  >
    <rect x="3" y="4" width="18" height="16" rx="3" />
    <path d="M15 4v16" />
  </svg>
</template>
