<script setup lang="ts">
import { ref, watchPostEffect } from 'vue'
import type { Rect } from '@codemirror/view'
import UiButton from '../ui/UiButton.vue'
import UiPopover from '../ui/UiPopover.vue'
import OverlayScrollbar from '../ui/OverlayScrollbar.vue'
import type { Skill } from './lib/skillSlash'

const props = defineProps<{ caret: Rect; options: Skill[]; active: number }>()
const emit = defineEmits<{ pick: [name: string]; close: []; highlight: [index: number] }>()
const anchor = ref<HTMLElement | null>(null)
const list = ref<HTMLElement | null>(null)

watchPostEffect(() => {
  list.value?.children[props.active]?.scrollIntoView({ block: 'nearest' })
})
</script>

<template>
  <span ref="anchor" class="caret" aria-hidden="true"
    :style="{ left: `${caret.left}px`, top: `${caret.top}px`, height: `${caret.bottom - caret.top}px` }" />
  <!-- UiMenu 仅支持点击触发，且滚动即关闭。此处用同一定位内核的受控浮层，编辑器一直持有焦点。 -->
  <UiPopover :open="!!anchor" :anchor="anchor" @update:open="!$event && emit('close')">
    <div class="skill-menu ec-stage" @mousedown.prevent>
      <div ref="list" class="options" role="listbox" aria-label="选择技能">
        <UiButton v-for="(skill, index) of options" :key="skill.name"
          class="option" quaternary block role="option" :aria-selected="index === active" :tabindex="-1"
          @mousemove="emit('highlight', index)" @click="emit('pick', skill.name)">
          <span>/{{ skill.name }}</span>
          <small>{{ skill.description }}</small>
        </UiButton>
      </div>
      <OverlayScrollbar :target="list" />
    </div>
  </UiPopover>
</template>

<style scoped>
.caret { position: fixed; pointer-events: none; visibility: hidden }
.skill-menu { position: relative; width: min(300px, calc(100vw - 20px)) }
.options {
  padding: 5px;
  max-height: min(248px, 35vh);
  overflow: auto;
  scrollbar-width: none;
  overscroll-behavior: contain;
}
.options .option {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  padding: 7px 10px;
  gap: 3px;
  color: var(--ec-fg);
  text-align: left;
}
.options .option[aria-selected="true"] {
  color: var(--ec-accent);
  background: color-mix(in srgb, var(--ec-accent) 12%, transparent);
}
.option span, .option small { overflow: hidden; text-overflow: ellipsis }
.option small { color: var(--ec-fg-muted); font-size: var(--ec-text-meta); font-weight: 400 }
</style>
