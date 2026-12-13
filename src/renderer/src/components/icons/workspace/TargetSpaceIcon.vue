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
      d="M8 2.6a5.4 5.4 0 1 0 0 10.8 5.4 5.4 0 0 0 0-10.8"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <path
      d="M8 5.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <path d="M8 7.9h.01" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
</template>
