<script lang="ts">
// 尺寸 / class 直接落到内部 svg 上，避免多包一层标签。
export default { inheritAttrs: false }
</script>

<template>
  <svg v-bind="$attrs" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M9.9 3.4 12.6 6.1M3.2 12.8l.35-2.6 6.3-6.3a.9.9 0 0 1 1.27 0l1 1a.9.9 0 0 1 0 1.27l-6.3 6.3-2.62.33Z"
      stroke="currentColor"
      stroke-width="1.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
</template>
