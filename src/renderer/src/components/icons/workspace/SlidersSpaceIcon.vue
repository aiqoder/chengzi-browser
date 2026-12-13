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
    <path d="M3 5.2h10" stroke-linecap="round" stroke-linejoin="round" />
    <path d="M3 8h10" stroke-linecap="round" stroke-linejoin="round" />
    <path d="M3 10.8h10" stroke-linecap="round" stroke-linejoin="round" />
    <path
      d="M4.8 5.2a.8.8 0 1 0 1.6 0 .8.8 0 0 0-1.6 0"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <path
      d="M9 8a.8.8 0 1 0 1.6 0 .8.8 0 0 0-1.6 0"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <path
      d="M5.6 10.8a.8.8 0 1 0 1.6 0 .8.8 0 0 0-1.6 0"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
</template>
