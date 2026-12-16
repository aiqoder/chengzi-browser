<script setup lang="ts">
import { computed, ref } from 'vue'
import { LoaderCircle, MessageSquarePlus, Search, Trash2, X } from 'lucide-vue-next'
import type { Chat } from '../../../shared/types'

const props = defineProps<{ list: Chat[]; current: string; pending: Set<string> }>()
const emit = defineEmits<{ create: []; select: [chat: Chat]; remove: [chat: Chat] }>()
const query = ref('')
const matches = computed(() => {
  const term = query.value.trim().toLowerCase()
  if (!term) return props.list.filter(c => !c.schedule || c.turns.length > 1 || c.id === props.current)
  return props.list.filter(c => c.name.toLowerCase().includes(term) || c.schedule?.title.toLowerCase().includes(term)
    || c.turns.some(t => t.prompt.toLowerCase().includes(term)))
})
function clearSearch(event: KeyboardEvent) {
  if (!query.value) return
  event.stopPropagation()
  query.value = ''
}
function date(stamp: number) {
  const d = new Date(stamp)
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
}
</script>

<template>
  <aside aria-label="历史聊天">
    <header class="row">
      <strong>历史聊天</strong><span class="spacer" />
      <button class="ico" title="新对话" @click="emit('create')"><MessageSquarePlus /></button>
    </header>
    <label class="row search">
      <Search /><input v-model="query" placeholder="搜索对话" aria-label="搜索历史对话"
        autocomplete="off" spellcheck="false" @keydown.esc="clearSearch">
      <button v-if="query" class="ico" title="清空搜索" @click="query = ''"><X /></button>
    </label>
    <div class="entries">
      <p v-if="!matches.length" class="muted">{{ query.trim() ? '没有匹配的对话' : '暂无历史聊天' }}</p>
      <div v-for="c in matches" :key="c.id" class="entry row" :class="{ selected: c.id === current }">
        <button class="clip" :title="c.turns[0]?.prompt" :aria-current="c.id === current" @click="emit('select', c)">
          {{ c.schedule?.title || c.turns[0]?.prompt || c.name }}
        </button>
        <LoaderCircle v-if="c.turns.some(t => pending.has(t.id))" class="spin" aria-label="运行中" />
        <time v-else-if="c.updated">{{ date(c.updated) }}</time>
        <button class="ico delete" title="删除对话" @click="emit('remove', c)"><Trash2 /></button>
      </div>
    </div>
  </aside>
</template>

<style scoped>
aside { display:flex; flex-direction:column; min-width:0; background:var(--paper); border-right:1px solid var(--line) }
header { height:56px; flex:none; padding:0 12px 0 18px }
header button { color:var(--accent) }
.search { flex:none; margin:0 12px 12px; padding:0 9px; height:34px; border-radius:9px; background:var(--soft); color:var(--muted) }
.search:focus-within { box-shadow:0 0 0 1px var(--focus) }
.search input { flex:1; height:100%; color:var(--ink); font-size:13px }
.search svg,.entry svg { width:14px; height:14px }
.entries { overflow:auto; padding:0 8px 12px }
p { text-align:center; margin:24px 0 }
.entry { position:relative; padding:0 10px; height:39px; color:var(--secondary); border-radius:8px }
.entry:hover { background:var(--hover) }
.selected,.selected:hover { background:var(--tint); color:var(--accent); font-weight:550 }
.entry .clip { flex:1; text-align:left; font-size:13px; height:100% }
time { font-size:11px; color:var(--muted); font-variant-numeric:tabular-nums }
.ico.delete,.search .ico { width:24px; height:24px }
.delete { display:none; margin-right:-5px }
.entry:is(:hover,:focus-within) .delete { display:grid }
.entry:is(:hover,:focus-within) :is(time,.spin) { display:none }
.delete:hover { color:var(--danger) }
</style>
