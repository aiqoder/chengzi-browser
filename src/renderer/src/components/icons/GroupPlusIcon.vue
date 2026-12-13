<script lang="ts">
// 尺寸 / class 直接落到内部 svg 上，避免多包一层标签。
export default { inheritAttrs: false }
</script>

<template>
  <svg v-bind="$attrs" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <!-- 分组卡片轮廓 + 加号：和「新建目录」的文件夹加号区分开 -->
    <rect
      x="2.4"
      y="2.4"
      width="11.2"
      height="11.2"
      rx="3"
      stroke="currentColor"
      stroke-width="1.2"
    />
    <path
      d="M8 5.4v5.2M5.4 8h5.2"
      stroke="currentColor"
      stroke-width="1.2"
      stroke-linecap="round"
    />
  </svg>
</template>
