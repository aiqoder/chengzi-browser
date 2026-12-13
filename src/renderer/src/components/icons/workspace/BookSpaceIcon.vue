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
    <path
      d="M8 5.1c0-.7-.6-1.2-1.3-1.2H4v8.3h2.7c.7 0 1.3.5 1.3 1.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <path
      d="M8 5.1c0-.7.6-1.2 1.3-1.2H12v8.3h-2.7c-.7 0-1.3.5-1.3 1.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
</template>
