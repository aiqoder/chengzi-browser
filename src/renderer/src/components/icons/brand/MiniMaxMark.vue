<script lang="ts">
// 尺寸 / class 直接落到内部 svg 上，避免多包一层标签。
export default { inheritAttrs: false }
</script>

<template>
  <svg v-bind="$attrs" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path
      fill="none"
      stroke="#e11d48"
      stroke-width="1.8"
      stroke-linecap="round"
      d="M4 14c1.2-4 2.2-4 3.2 0s2 4 3.2 0 2-4 3.2 0 2 4 3.2 0 2-4 3.2 0"
    />
  </svg>
</template>
