<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import { Check, ChevronDown, Plus, X } from 'lucide-vue-next'
import UiPopover from './ui/UiPopover.vue'

const props = defineProps<{ options?: string[]; loading: boolean }>()
const emit = defineEmits<{ open: [] }>()
const selected = defineModel<string[]>({ required: true })
const current = defineModel<string>('current', { required: true })
const anchor = ref<HTMLElement | null>(null)
const input = ref<HTMLInputElement>()
const listId = useId()
const open = ref(false)
const query = ref('')
const index = ref(0)
const keyword = computed(() => query.value.trim())
const known = computed(() => new Set([...(props.options ?? []), ...selected.value]))
const options = computed(() => {
  const search = keyword.value.toLowerCase()
  const matches = [...known.value].filter(id => id.toLowerCase().includes(search))
  if (search && !known.value.has(keyword.value)) matches.push(keyword.value)
  return matches
})
const activeId = computed(() => open.value && options.value[index.value] ? `${listId}-${index.value}` : undefined)

watch(open, visible => {
  if (visible) emit('open')
  else query.value = ''
  index.value = 0
})
watch(query, () => { index.value = 0 })
watch(options, items => {
  if (index.value >= items.length) index.value = 0
})

function toggle(id: string) {
  const next = selected.value.includes(id)
    ? selected.value.filter(item => item !== id)
    : [...selected.value, id]
  selected.value = next
  if (!next.includes(current.value)) current.value = next[0] ?? ''
  query.value = ''
}

async function onKeydown(event: KeyboardEvent) {
  if (event.isComposing || !['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return
  event.preventDefault()
  if (!open.value) {
    open.value = true
    return
  }
  const count = options.value.length
  if (!count) return
  if (event.key === 'Enter') {
    toggle(options.value[index.value])
    return
  }
  index.value = (index.value + (event.key === 'ArrowDown' ? 1 : -1) + count) % count
  await nextTick()
  if (activeId.value) document.getElementById(activeId.value)?.scrollIntoView({ block: 'nearest' })
}
</script>

<template>
  <div class="select">
    <div ref="anchor" class="row control">
      <input ref="input" v-model="query" role="combobox" aria-label="选择模型，可多选" aria-autocomplete="list"
        :aria-expanded="open" :aria-controls="open ? listId : undefined" :aria-activedescendant="activeId"
        :placeholder="selected.length ? '继续添加模型' : '选择模型，或输入模型 ID'" maxlength="160"
        autocomplete="off" spellcheck="false" @click="open = true" @input="open = true"
        @keydown="onKeydown" @blur="open = false">
      <small v-if="selected.length">已选 {{ selected.length }}</small>
      <button type="button" tabindex="-1" :aria-label="open ? '收起模型列表' : '展开模型列表'"
        @mousedown.prevent @click="input?.focus(); open = !open">
        <ChevronDown :class="{ flipped: open }" />
      </button>
    </div>
    <UiPopover v-model:open="open" :anchor="anchor" match-width>
      <div :id="listId" class="options" role="listbox" aria-label="模型" aria-multiselectable="true" @mousedown.prevent>
        <small v-if="loading" role="status">正在获取模型列表…</small>
        <small v-else-if="!options.length">没有可用列表，可输入模型 ID 后按回车添加</small>
        <button v-for="(id, i) in options" :id="`${listId}-${i}`" :key="id" type="button" role="option"
          class="row option" :class="{ active: i === index }" tabindex="-1" :title="id"
          :aria-selected="selected.includes(id)" @mousemove="index = i" @click="toggle(id)">
          <template v-if="!known.has(id)">
            <Plus /><span class="clip">添加「{{ id }}」</span>
          </template>
          <template v-else>
            <span class="box"><Check v-if="selected.includes(id)" /></span>
            <span class="clip">{{ id }}</span>
          </template>
        </button>
      </div>
    </UiPopover>
    <div v-if="selected.length" class="row tags">
      <div v-for="id in selected" :key="id" class="row tag" :class="{ current: id === current }">
        <button type="button" class="row pick" :aria-pressed="id === current"
          :title="id === current ? id : `使用 ${id}`" @click="current = id">
          <Check v-if="id === current" /><span class="clip">{{ id }}</span>
        </button>
        <button type="button" class="remove" :aria-label="`移除 ${id}`" @click="toggle(id)"><X /></button>
      </div>
    </div>
    <small v-if="selected.length > 1">点击标签选择保存后使用的模型，也可在聊天框切换。</small>
  </div>
</template>

<style scoped>
.select { display:grid; gap:7px; min-width:0; margin-top:-6px }
.control { padding:0 4px 0 12px; background:var(--ec-field); border:1px solid var(--ec-field-border); border-radius:10px }
.control:focus-within { border-color:var(--accent) }
.control input { flex:1; height:38px }
.control button,.remove,.box { display:grid; place-items:center; flex:none }
.control button { width:30px; height:30px; color:var(--muted); border-radius:7px }
.control button:hover,.remove:hover,.pick:hover { background:var(--hover) }
.flipped { transform:rotate(180deg) }
.options { padding:4px; font-size:13px }
.options small { display:block; padding:8px }
.option { width:100%; padding:8px; gap:9px; border-radius:7px; text-align:left }
.option.active { background:var(--hover) }
.box { width:16px; height:16px; border:1px solid var(--edge); border-radius:4px }
.option[aria-selected=true] .box { background:var(--accent); border-color:var(--accent); color:var(--ec-on-accent) }
.tags { flex-wrap:wrap }
.tag { max-width:100%; gap:0; background:var(--soft); border-radius:8px; font-size:12px }
.tag.current { background:var(--tint); color:var(--accent) }
.pick { padding:5px 6px 5px 9px; border-radius:8px 0 0 8px; gap:4px }
.remove { width:22px; height:22px; margin-right:3px; border-radius:6px }
.tag svg,.box svg { width:13px; height:13px; stroke-width:2.4 }
</style>
