<script setup lang="ts">
import { computed, ref, watch } from 'vue'

const props = defineProps<{
  name: string
  /** 头像地址；也可能是一两个字符的图文（emoji、简称），服务端允许这么填。 */
  image?: string
  /** 直径，默认 20。 */
  size?: number
}>()

const palette = ['#3557f5', '#0a7a56', '#c2410c', '#6d5bd0', '#e11d48', '#0e7490']

/**
 * 头像字段不一定是图片地址：后台可以填 emoji 或简称。
 * 这类值塞进 <img> 只会裂图（相对地址解析成站点路径，拿到的是 HTML），
 * 所以先按「短文本、不含路径字符」把它识别出来，直接当文字渲染。
 */
function looksLikeText(value: string): boolean {
  if (!value) return false
  if (value.length > 8) return false
  return !/[\\/.:]/.test(value)
}

const text = computed(() => {
  const value = (props.image ?? '').trim()
  return looksLikeText(value) ? value : ''
})

/** 头像地址失效时退回首字母，别把裂图摆在界面上。 */
const failed = ref(false)
watch(
  () => props.image,
  () => {
    failed.value = false
  }
)
const showImage = computed(() => Boolean(props.image) && !text.value && !failed.value)

const initial = computed(() => {
  const name = props.name.trim()
  return name ? name.slice(0, 1).toUpperCase() : '?'
})

/** 圆形里显示的字：优先用服务端的短文本，否则用名称首字。 */
const face = computed(() => text.value || initial.value)

const color = computed(() => {
  let index = 0
  for (const char of props.name) index = (index + char.charCodeAt(0)) % palette.length
  return palette[index]
})

const box = computed(() => ({
  width: `${props.size ?? 20}px`,
  height: `${props.size ?? 20}px`
}))

const faceStyle = computed(() => ({
  ...box.value,
  background: color.value,
  fontSize: `${Math.max(10, Math.round((props.size ?? 20) * 0.55))}px`
}))
</script>

<template>
  <img v-if="showImage" :src="image" alt="" class="ui-avatar" :style="box" @error="failed = true" />
  <span v-else class="ui-avatar fallback" :style="faceStyle">{{ face }}</span>
</template>

<style scoped>
.ui-avatar {
  display: grid;
  flex-shrink: 0;
  place-items: center;
  overflow: hidden;
  border-radius: 999px;
  object-fit: cover;
}

.fallback {
  color: #fff;
  font-weight: 600;
  line-height: 1;
}
</style>
