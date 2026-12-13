<script lang="ts">
// 尺寸 / class 直接落到内部 svg 上，避免多包一层标签。
export default { inheritAttrs: false }
</script>

<template>
  <svg v-bind="$attrs" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x="3" y="4.25" width="10" height="8" rx="2" stroke="currentColor" stroke-width="1.2" />
    <path d="M8 2.4v1.85" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
    <circle cx="6.3" cy="8.15" r="0.7" fill="currentColor" />
    <circle cx="9.7" cy="8.15" r="0.7" fill="currentColor" />
  </svg>
</template>
