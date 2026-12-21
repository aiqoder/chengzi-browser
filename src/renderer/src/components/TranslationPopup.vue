<script setup lang="ts">
import { computed } from 'vue'
import { ArrowRight, Check, Languages, RotateCcw, Settings } from 'lucide-vue-next'
import { active, manage, state, translatePage } from '@/stores/browser'
import { languages, readingModes, translationEngineLabel, translationTarget } from '../../../shared/translation'

const page = computed(() => active.value?.translation)
const settings = computed(() => state.value.translation)
const source = computed(() => {
  const code = page.value?.language
  if (!code) return '自动检测'
  try { return new Intl.DisplayNames('zh-CN', { type: 'language' }).of(code) || code }
  catch { return code }
})
</script>

<template>
  <template v-if="page && settings">
    <div class="header">
      <strong class="row"><Languages />{{ source }}<ArrowRight />{{ languages[translationTarget(settings)] }}</strong>
      <small>待译文字将发送至 {{ translationEngineLabel(settings) }}</small>
      <div v-if="page.error" role="alert" class="failure">{{ page.error }}</div>
    </div>
    <button v-for="(name, id) in readingModes" :key="id" class="row option" :aria-pressed="page.mode === id"
      @click="translatePage(id)">
      {{ page.error && page.mode === id ? '重试 · ' : '' }}{{ name }}<span class="spacer" /><Check v-if="page.mode === id" />
    </button>
    <button class="row option" :disabled="page.mode === 'original'" @click="translatePage('original')">
      {{ page.busy ? '停止翻译并恢复原文' : '恢复原文' }}<span class="spacer" /><RotateCcw />
    </button>
    <hr>
    <button class="row option" @click="manage('settings', 'translation')"><Settings />网页翻译设置</button>
  </template>
</template>

<style scoped>
.header { padding:12px 13px; display:grid; gap:6px }
.header strong { font-size:15px; font-weight:550; gap:10px }
.header svg,.option[aria-pressed=true] { color:var(--solid) }
</style>
