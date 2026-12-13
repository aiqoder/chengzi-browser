<script lang="ts">
// 尺寸 / class 直接落到内部 svg 上，避免多包一层标签。
export default { inheritAttrs: false }
</script>

<template>
  <svg v-bind="$attrs" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
    <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" stroke-width="1.4" stroke-linecap="round" />
    <circle cx="6" cy="4.5" r="1.5" stroke-width="1.2" />
    <circle cx="10" cy="8" r="1.5" stroke-width="1.2" />
    <circle cx="7" cy="11.5" r="1.5" stroke-width="1.2" />
  </svg>
</template>
