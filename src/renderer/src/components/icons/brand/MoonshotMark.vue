<script lang="ts">
// 尺寸 / class 直接落到内部 svg 上，避免多包一层标签。
export default { inheritAttrs: false }
</script>

<template>
  <svg v-bind="$attrs" viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="9" fill="currentColor" />
    <path
      fill="var(--ec-canvas-subtle)"
      d="M9.2 7.2h2.1l3.6 6.2V7.2H17v9.6h-2.1l-3.6-6.2v6.2H9.2V7.2z"
    />
  </svg>
</template>
