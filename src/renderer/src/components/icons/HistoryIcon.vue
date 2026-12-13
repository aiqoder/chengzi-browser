<script lang="ts">
// 尺寸 / class 直接落到内部 svg 上，避免多包一层标签。
export default { inheritAttrs: false }
</script>

<template>
  <svg v-bind="$attrs" viewBox="0 0 16 16" class="h-4 w-4" fill="none" aria-hidden="true">
    <path
      d="M8 1.5a6.5 6.5 0 1 1-6.28 8.24M1.5 4V7.5H5M1.72 9.74C1.575 9.185 1.5 8.602 1.5 8"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <path
      d="M8 4.8V8l2.4 1.6"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
</template>
