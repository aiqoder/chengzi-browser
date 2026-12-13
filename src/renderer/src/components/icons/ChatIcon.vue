<script lang="ts">
// 尺寸 / class 直接落到内部 svg 上，避免多包一层标签。
export default { inheritAttrs: false }
</script>

<template>
  <svg v-bind="$attrs" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M13.4 7.3c0 2.95-2.42 5.35-5.4 5.35-.72 0-1.4-.14-2.03-.4L2.8 13.4l.72-2.62A5.18 5.18 0 0 1 2.6 7.3c0-2.95 2.42-5.35 5.4-5.35s5.4 2.4 5.4 5.35Z"
      stroke="currentColor"
      stroke-width="1.2"
      stroke-linejoin="round"
    />
    <path
      d="M5.7 7.15h.01M8 7.15h.01M10.3 7.15h.01"
      stroke="currentColor"
      stroke-width="1.6"
      stroke-linecap="round"
    />
  </svg>
</template>
