<script setup lang="ts">
// 单个图标：形状固定，尺寸交给 class / width，颜色跟随 currentColor。
// 三点横向省略号，用实心圆点绘制。
defineOptions({ inheritAttrs: false })
</script>

<template>
  <svg v-bind="$attrs" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <circle cx="5" cy="12" r="1.6" />
    <circle cx="12" cy="12" r="1.6" />
    <circle cx="19" cy="12" r="1.6" />
  </svg>
</template>
