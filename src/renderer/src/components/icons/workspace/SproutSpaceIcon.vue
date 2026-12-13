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
    <path d="M8 13.4V8.6" stroke-linecap="round" stroke-linejoin="round" />
    <path
      d="M8 8.6c0-2.2 1.8-4 4-4 0 2.2-1.8 4-4 4Z"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <path
      d="M8 10.4c0-1.8-1.5-3.3-3.3-3.3 0 1.8 1.5 3.3 3.3 3.3Z"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
</template>
