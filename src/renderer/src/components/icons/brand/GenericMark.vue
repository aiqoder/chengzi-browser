<script setup lang="ts">
import { computed } from 'vue'
import { genericMarkColor, genericMarkLetter } from './marks'

// 尺寸 / class 直接落到内部 svg 上，避免多包一层标签。
defineOptions({ inheritAttrs: false })

const props = defineProps<{
  /** 供应商名或模型名：取首字母，并按名称散列底色。 */
  name: string
}>()

const letter = computed(() => genericMarkLetter(props.name))
const color = computed(() => genericMarkColor(props.name))
</script>

<template>
  <svg v-bind="$attrs" viewBox="0 0 24 24" aria-hidden="true">
    <rect width="24" height="24" rx="6" :fill="color" />
    <text
      x="12"
      y="12"
      text-anchor="middle"
      dominant-baseline="central"
      font-size="12"
      font-weight="700"
      fill="#fff"
    >
      {{ letter }}
    </text>
  </svg>
</template>
