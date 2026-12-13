<script setup lang="ts">
// 带外框的编辑图标：方框 + 铅笔，语义是「编辑/新建」，比裸铅笔更像一个可点的入口。
withDefaults(defineProps<{ strokeWidth?: number | string }>(), {
  strokeWidth: 1.8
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
    <path d="M12 3.5H5.5A2 2 0 0 0 3.5 5.5v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2V12" />
    <path d="M17.9 3.1a2.05 2.05 0 0 1 2.9 2.9L9.6 17.2l-3.9 1 1-3.9Z" />
  </svg>
</template>
