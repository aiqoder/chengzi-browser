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
      d="M8 2.6c2.2 1.4 3.4 3.7 3.4 6.2v2.3H4.6v-2.3c0-2.5 1.2-4.8 3.4-6.2Z"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <path
      d="M9.1 7.8a1.1 1.1 0 1 0-2.2 0 1.1 1.1 0 0 0 2.2 0"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <path d="M4.6 9.6 3.3 11.4" stroke-linecap="round" stroke-linejoin="round" />
    <path d="M11.4 9.6 12.7 11.4" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
</template>
