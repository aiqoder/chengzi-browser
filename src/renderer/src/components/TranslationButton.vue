<script setup lang="ts">
import { computed } from 'vue'
import { Languages, LoaderCircle, TriangleAlert } from 'lucide-vue-next'
import { languages, readingModes, translationTarget } from '../../../shared/translation'
import { active, popup, state, togglePopup } from '@/stores/browser'

const page = computed(() => active.value?.translation)
const settings = computed(() => state.value.translation)
const target = computed(() => translationTarget(settings.value!))
</script>

<template>
  <div v-if="settings && page && !active?.locked && !active?.error" class="row translation" :class="{ highlight: page.mode !== 'original' }">
    <button type="button" data-popup="translation" class="row control" :aria-expanded="popup === 'translation'"
      :title="page.error || '网页翻译 · ' + languages[target]" aria-label="网页翻译" @click="togglePopup('translation')">
      <template v-if="page.error"><TriangleAlert />翻译失败</template>
      <template v-else-if="page.busy"><LoaderCircle class="spin" />翻译中</template>
      <template v-else><Languages /><span v-if="page.mode !== 'original'">{{ readingModes[page.mode] }}</span></template>
    </button>
  </div>
</template>

<style scoped>
.translation { gap:0; border-radius:16px; flex:none; overflow:hidden; color:var(--secondary); font-size:12px }
.highlight { background:var(--tint); color:var(--solid) }
.translation button { height:27px; padding:0 7px; white-space:nowrap }
.translation button:hover,.control[aria-expanded=true] { background:var(--hover) }
.control svg { width:15px; height:15px }
@media (prefers-reduced-motion:no-preference) {
  .spin { animation:turn 1s linear infinite }
}
@keyframes turn { to { transform:rotate(360deg) } }
</style>
