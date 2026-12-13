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
      d="M8 2.8a5.2 5.2 0 1 0 0 10.4 5.2 5.2 0 0 0 0-10.4"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <path d="M5.5 7.2h.01" stroke-linecap="round" stroke-linejoin="round" />
    <path d="M7.6 5.4h.01" stroke-linecap="round" stroke-linejoin="round" />
    <path d="M10.1 7.4h.01" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
</template>
