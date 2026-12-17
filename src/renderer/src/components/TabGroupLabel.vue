<script setup lang="ts">
import { computed } from 'vue'
import { ChevronRight, Folder, Sparkles, X } from 'lucide-vue-next'
import type { TabGroup } from '../../../shared/types'
import { act, state } from '@/stores/browser'

const props = defineProps<{ group: TabGroup; collapsed: boolean }>()
defineEmits<{ toggle: [id: string] }>()
const tabs = computed(() => state.value.tabs.filter(t => t.groupId === props.group.id))
const locked = computed(() => tabs.value.some(t => t.locked))
const handoff = computed(() => tabs.value.find(t => t.id === props.group.handoffTabId))
</script>

<template>
  <div class="group row" :class="{ ai: group.ai, selected: collapsed && tabs.some(t => t.id === state.active) }">
    <button class="row name" :aria-expanded="!collapsed" :title="group.title + (collapsed ? ' · 展开标签页组' : ' · 折叠标签页组')"
      @click="$emit('toggle', group.id)">
      <Sparkles v-if="group.ai" /><Folder v-else />
      <span class="clip">{{ group.title }}</span>
      <span>{{ tabs.length }}</span>
      <ChevronRight class="arrow" />
    </button>
    <button v-if="handoff && !locked" class="handoff" title="打开需要你操作的页面"
      @click="act({ type: 'switch', id: handoff.id })">接手</button>
    <button v-if="!locked" class="close" title="关闭标签页组" @click="act({ type: 'close-group', groupId: group.id })"><X /></button>
  </div>
</template>

<style scoped>
.group { flex:none; margin:3px 4px 6px 7px; background:var(--soft); color:var(--secondary); gap:1px; border-radius:7px; font-size:12px; font-weight:550 }
.ai { color:var(--solid); background:var(--tint) }
.selected { outline:1px solid currentColor }
button { height:100%; border-radius:6px }
button:hover { background:var(--hover) }
.name { gap:5px; padding:0 5px 0 8px }
.name .clip { max-width:100px }
.group svg { width:13px; height:13px }
[aria-expanded=true] .arrow { transform:rotate(90deg) }
.close { display:grid; place-items:center; width:22px }
.handoff { padding:0 5px; color:var(--ec-on-accent); background:var(--solid) }
.handoff:hover { background:var(--solid); filter:brightness(.92) }
</style>
