<script lang="ts">
// 尺寸 / class 直接落到内部 svg 上，避免多包一层标签。
export default { inheritAttrs: false }
</script>

<template>
  <svg v-bind="$attrs" viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="#d97757"
      d="M6.2 19.2 12 4.6l5.8 14.6h-2.4l-1.2-3.2H9.8l-1.2 3.2H6.2zm4.1-5.2h3.4L12 9.2l-1.7 4.8z"
    />
  </svg>
</template>
