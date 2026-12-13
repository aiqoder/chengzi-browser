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
    <path d="M6.4 2.6h3.2" stroke-linecap="round" stroke-linejoin="round" />
    <path
      d="M6.9 2.8v3.3L4.6 10.9c-.7 1.1.1 2.5 1.4 2.5h4c1.3 0 2.1-1.4 1.4-2.5L9.1 6.1V2.8"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <path d="M6.1 9.9h3.8" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
</template>
