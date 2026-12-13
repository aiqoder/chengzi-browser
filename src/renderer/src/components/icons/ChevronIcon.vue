<script setup lang="ts">
defineProps<{
  open?: boolean
}>()
// 尺寸 / class 等透传属性直接落到内部 svg 上，避免多包一层标签。
defineOptions({ inheritAttrs: false })
</script>

<template>
  <svg
    v-bind="$attrs"
    viewBox="0 0 16 16"
    class="h-3 w-3 shrink-0 transition-transform"
    :class="open ? 'rotate-90' : ''"
    fill="none"
    aria-hidden="true"
  >
    <path
      d="M6 4.5 9.5 8 6 11.5"
      stroke="currentColor"
      stroke-width="1.6"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
</template>
