<script lang="ts">
// 尺寸 / class 直接落到内部 svg 上，避免多包一层标签。
export default { inheritAttrs: false }
</script>

<template>
  <svg v-bind="$attrs" viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="currentColor"
      d="M12 2.2c.5 0 .9.3 1.1.7l1.5 3.1 3.4.5c.5.1.8.5.8 1s-.3.9-.7 1.1L15.4 11l.6 3.4c.1.5-.1 1-.6 1.2-.4.2-.9.2-1.3 0L12 14.1l-2.1 1.5c-.4.3-.9.2-1.3 0-.5-.2-.7-.7-.6-1.2l.6-3.4-2.7-2.4c-.4-.3-.6-.8-.5-1.2.1-.5.5-.8 1-.8l3.4-.5 1.5-3.1c.2-.4.6-.7 1.1-.7z"
    />
    <circle cx="12" cy="12" r="2.1" fill="var(--ec-canvas-subtle)" />
  </svg>
</template>
