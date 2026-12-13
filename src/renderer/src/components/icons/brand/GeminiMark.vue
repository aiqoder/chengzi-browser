<script lang="ts">
// 尺寸 / class 直接落到内部 svg 上，避免多包一层标签。
export default { inheritAttrs: false }
</script>

<template>
  <svg v-bind="$attrs" viewBox="0 0 24 24" aria-hidden="true">
    <path fill="#4d7cfe" d="M12 2.2 13.8 9 20.6 12 13.8 15 12 21.8 10.2 15 3.4 12 10.2 9 12 2.2z" />
  </svg>
</template>
