<script setup lang="ts">
/**
 * 文件树里的文件夹图标：展开/收起两态。
 * 描边颜色用暖黄（和文件类型角标区分开），展开时多一层"打开"的底面。
 */
defineProps<{
  /** 是否展开（决定文件夹图标的形态） */
  open?: boolean
}>()
// 尺寸 / class 等透传属性直接落到内部 svg 上，避免多包一层标签。
defineOptions({ inheritAttrs: false })
</script>

<template>
  <svg
    v-bind="$attrs"
    viewBox="0 0 24 24"
    fill="none"
    stroke="#d9a441"
    stroke-width="1.7"
    aria-hidden="true"
  >
    <path v-if="open" d="M3 8a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v2H5l-2 6V8z" />
    <path v-else d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    <path
      v-if="open"
      d="M3.5 14h17l-1.8 5.2a2 2 0 0 1-1.9 1.3H5.2a2 2 0 0 1-1.9-1.4z"
      stroke="#b8863b"
    />
  </svg>
</template>
