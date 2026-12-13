<script lang="ts">
// 尺寸 / class 直接落到内部 svg 上，避免多包一层标签。
export default { inheritAttrs: false }
</script>

<template>
  <svg v-bind="$attrs" viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="#2563eb"
      d="M12 3.2 14.2 9H20l-4.6 3.4L17 18.8 12 15.4 7 18.8l1.6-6.4L4 9h5.8L12 3.2z"
    />
  </svg>
</template>
