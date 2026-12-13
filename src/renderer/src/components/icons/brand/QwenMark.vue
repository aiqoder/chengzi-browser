<script lang="ts">
// 尺寸 / class 直接落到内部 svg 上，避免多包一层标签。
export default { inheritAttrs: false }
</script>

<template>
  <svg v-bind="$attrs" viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="#7c3aed"
      d="M8 4.5h6.2a5.3 5.3 0 0 1 0 10.6H11V19.5H8V4.5zm3 3v4.6h3.1a2.3 2.3 0 0 0 0-4.6H11z"
    />
  </svg>
</template>
