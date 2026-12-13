<script lang="ts">
// 尺寸 / class 直接落到内部 svg 上，避免多包一层标签。
export default { inheritAttrs: false }
</script>

<template>
  <svg v-bind="$attrs" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M2.15 4.7c0-.6.5-1.1 1.1-1.1h2.15l1.05 1.15h6.2c.6 0 1.1.5 1.1 1.1v5.35c0 .6-.5 1.1-1.1 1.1H3.25c-.6 0-1.1-.5-1.1-1.1V4.7Z"
      stroke="currentColor"
      stroke-width="1.2"
      stroke-linejoin="round"
    />
    <path
      d="M8 6.85v3.5M6.25 8.6h3.5"
      stroke="currentColor"
      stroke-width="1.2"
      stroke-linecap="round"
    />
  </svg>
</template>
