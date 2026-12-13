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
    <path d="M3 7.4 8 3.2l5 4.2" stroke-linecap="round" stroke-linejoin="round" />
    <path
      d="M4.4 6.8V12c0 .4.3.7.7.7h5.8c.4 0 .7-.3.7-.7V6.8"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <path d="M6.9 12.7v-2.6h2.2v2.6" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
</template>
