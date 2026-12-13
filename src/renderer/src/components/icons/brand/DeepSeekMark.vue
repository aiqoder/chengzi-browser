<script lang="ts">
// 尺寸 / class 直接落到内部 svg 上，避免多包一层标签。
export default { inheritAttrs: false }
</script>

<template>
  <svg v-bind="$attrs" viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="#4c6ef5"
      d="M3.6 13.2c.4-4.2 3.8-7.2 8-7.2 2.6 0 4.4 1 5.8 2.2.7.6 1.6.7 2.4.1.5-.4 1.3-.2 1.5.5.3 1.3-.2 2.8-1.4 3.8 1.1.7 1.8 1.9 1.8 3.3 0 2.7-2.5 4.8-6.4 4.8H9.2c-3.4 0-5.8-2.4-5.6-7.5z"
    />
    <circle cx="16.2" cy="11.2" r=".9" fill="#fff" />
  </svg>
</template>
