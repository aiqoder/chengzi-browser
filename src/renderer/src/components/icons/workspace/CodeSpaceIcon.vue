<script lang="ts">
// 尺寸 / class 直接落到内部 svg 上，避免多包一层标签。
export default { inheritAttrs: false }
</script>

<template>
  <svg
    v-bind="$attrs"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="1.2"
    aria-hidden="true"
  >
    <path d="M5.8 5.6 3.4 8l2.4 2.4" stroke-linecap="round" stroke-linejoin="round" />
    <path d="M10.2 5.6 12.6 8l-2.4 2.4" stroke-linecap="round" stroke-linejoin="round" />
    <path d="M9.1 4.5 6.9 11.5" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
</template>
