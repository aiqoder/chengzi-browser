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
      d="M8 2.4a3.5 3.5 0 0 1 2.1 6.3c-.4.3-.7.8-.8 1.3H6.7c-.1-.5-.4-1-.8-1.3A3.5 3.5 0 0 1 8 2.4Z"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <path d="M6.8 11.8h2.4" stroke-linecap="round" stroke-linejoin="round" />
    <path d="M7.3 13.4h1.4" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
</template>
