<script lang="ts">
// 尺寸 / class 直接落到内部 svg 上，避免多包一层标签。
export default { inheritAttrs: false }
</script>

<template>
  <svg v-bind="$attrs" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M2.75 4.75h1.9M8.15 4.75h5.1M2.75 11.25h5.1M12.15 11.25h1.1"
      stroke="currentColor"
      stroke-width="1.2"
      stroke-linecap="round"
    />
    <circle cx="6" cy="4.75" r="1.45" stroke="currentColor" stroke-width="1.2" />
    <circle cx="10" cy="11.25" r="1.45" stroke="currentColor" stroke-width="1.2" />
  </svg>
</template>
