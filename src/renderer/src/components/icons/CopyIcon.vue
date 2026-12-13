<script lang="ts">
// 尺寸 / class 直接落到内部 svg 上，避免多包一层标签。
export default { inheritAttrs: false }
</script>

<template>
  <svg v-bind="$attrs" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M5.9 5.9V3.9c0-.5.4-.9.9-.9h5.3c.5 0 .9.4.9.9v5.3c0 .5-.4.9-.9.9h-2"
      stroke="currentColor"
      stroke-width="1.3"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <path
      d="M3.9 5.3h5.1c.5 0 .9.4.9.9v5.3c0 .5-.4.9-.9.9H3.9c-.5 0-.9-.4-.9-.9V6.2c0-.5.4-.9.9-.9Z"
      stroke="currentColor"
      stroke-width="1.3"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
</template>
