<script setup lang="ts">
/**
 * 可输入的下拉选择框：从已有选项里选，也可以直接输入新值（例如新建书签文件夹）。
 * 下拉面板用 Popover API 贴在输入框下方，避免被原生 <dialog> 的滚动区域裁掉。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, useId, watch } from 'vue'
import { Check, ChevronDown, Folder, Plus } from 'lucide-vue-next'

const props = withDefaults(defineProps<{
  modelValue: string
  options: string[]
  placeholder?: string
  maxlength?: number
  creatable?: boolean
  ariaLabel?: string
}>(), {
  placeholder: '',
  maxlength: undefined,
  creatable: true,
  ariaLabel: '选项'
})
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const root = ref<HTMLElement>()
const input = ref<HTMLInputElement>()
const list = ref<HTMLElement>()
const open = ref(false)
const typed = ref(false)
const index = ref(0)
const listId = useId()

const items = computed(() => {
  const keyword = props.modelValue.trim().toLowerCase()
  const matched = !typed.value || !keyword
    ? props.options
    : props.options.filter(item => item.toLowerCase().includes(keyword))
  const rows = matched.map(value => ({ value, create: false }))
  const value = props.modelValue.trim()
  if (props.creatable && value && !props.options.includes(value)) rows.push({ value, create: true })
  return rows
})
const activeId = computed(() => open.value && items.value[index.value] ? `${listId}-${index.value}` : undefined)

watch(items, () => { if (index.value >= items.value.length) index.value = 0 })

function place() {
  const node = list.value
  const field = input.value
  if (!node || !field) return
  const rect = field.getBoundingClientRect()
  const width = Math.max(rect.width, 180)
  node.style.width = `${width}px`
  node.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`
  const height = node.offsetHeight
  const below = window.innerHeight - rect.bottom - 8
  const top = below < height && rect.top - 8 > below ? rect.top - height - 4 : rect.bottom + 4
  node.style.top = `${Math.max(8, Math.min(top, window.innerHeight - height - 8))}px`
}

async function reveal(typing: boolean) {
  const wasOpen = open.value
  open.value = true
  if (!wasOpen) {
    typed.value = typing
    index.value = typing ? 0 : Math.max(0, items.value.findIndex(item => item.value === props.modelValue))
  }
  await nextTick()
  const node = list.value
  if (!node) return
  if (!node.matches(':popover-open')) node.showPopover()
  input.value?.focus({ preventScroll: true })
  place()
}
function hide() {
  if (!open.value) return
  open.value = false
  if (list.value?.matches(':popover-open')) list.value.hidePopover()
}
function toggle() {
  if (open.value) hide()
  else void reveal(false)
}
function pick(value: string) {
  emit('update:modelValue', value)
  hide()
  input.value?.focus({ preventScroll: true })
}
function onInput(event: Event) {
  emit('update:modelValue', (event.target as HTMLInputElement).value)
  typed.value = true
  index.value = 0
  void reveal(true)
}
function onKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape') {
    if (!open.value) return
    event.preventDefault()
    event.stopPropagation()
    hide()
    return
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    if (!open.value) {
      void reveal(false)
      return
    }
    const count = items.value.length
    if (!count) return
    index.value = (index.value + (event.key === 'ArrowDown' ? 1 : -1) + count) % count
    void nextTick(() => {
      list.value?.querySelector<HTMLElement>(`[data-index="${index.value}"]`)?.scrollIntoView({ block: 'nearest' })
    })
    return
  }
  if (event.key === 'Enter') {
    if (!open.value) return
    event.preventDefault()
    const item = items.value[index.value]
    if (item) pick(item.value)
    else hide()
    return
  }
  if (event.key === 'Tab') hide()
}
function outside(event: Event) {
  const target = event.target as Node
  if (root.value?.contains(target) || list.value?.contains(target)) return
  hide()
}
function onResize() {
  if (open.value) place()
}
function onWindowBlur() {
  hide()
}

onMounted(() => {
  document.addEventListener('pointerdown', outside, true)
  window.addEventListener('resize', onResize)
  window.addEventListener('blur', onWindowBlur)
})
onUnmounted(() => {
  document.removeEventListener('pointerdown', outside, true)
  window.removeEventListener('resize', onResize)
  window.removeEventListener('blur', onWindowBlur)
  if (list.value?.matches(':popover-open')) list.value.hidePopover()
})
</script>

<template>
  <div ref="root" class="combo">
    <div class="combo-control">
      <input
        ref="input"
        :value="modelValue"
        class="field"
        :placeholder="placeholder"
        :maxlength="maxlength"
        :aria-label="ariaLabel"
        role="combobox"
        aria-autocomplete="list"
        :aria-expanded="open"
        :aria-controls="open ? listId : undefined"
        :aria-activedescendant="activeId"
        autocomplete="off"
        spellcheck="false"
        @input="onInput"
        @focus="!open && reveal(false)"
        @click="!open && reveal(false)"
        @keydown="onKeydown"
      >
      <button type="button" class="combo-toggle" tabindex="-1"
        :aria-label="open ? '收起选项' : '展开选项'"
        @mousedown.prevent @click="toggle">
        <ChevronDown class="combo-chevron" :class="{ flipped: open }" />
      </button>
    </div>
    <div v-if="open" :id="listId" ref="list" popover="manual" class="combo-list" role="listbox" :aria-label="ariaLabel">
      <button
        v-for="(item, i) in items"
        :id="`${listId}-${i}`"
        :key="item.create ? '__create' : item.value"
        type="button"
        role="option"
        class="combo-option"
        :class="{ create: item.create, active: i === index }"
        :data-index="i"
        tabindex="-1"
        :aria-selected="!item.create && item.value === modelValue"
        @mousedown.prevent
        @mousemove="index = i"
        @click="pick(item.value)"
      >
        <component :is="item.create ? Plus : Folder" />
        <span class="clip">{{ item.create ? `新建文件夹「${item.value}」` : item.value }}</span>
        <Check v-if="!item.create && item.value === modelValue" class="combo-check" />
      </button>
      <div v-if="!items.length" class="combo-empty">输入名称新建文件夹</div>
    </div>
  </div>
</template>

<style scoped>
.combo { position: relative; margin-top: 7px; min-width: 0 }
.combo-control { position: relative }
.combo-control input { margin-top: 0; padding-right: 38px; width: 100% }
.combo-toggle {
  position: absolute; right: 3px; top: 50%; transform: translateY(-50%);
  display: grid; place-items: center; width: 28px; height: 28px; border-radius: 8px; color: var(--muted);
}
.combo-toggle:hover { background: var(--hover); color: var(--ink) }
.combo-chevron { width: 15px; height: 15px; transition: transform .15s ease }
.combo-chevron.flipped { transform: rotate(180deg) }
.combo-list {
  position: fixed; inset: auto; margin: 0; z-index: 20; box-sizing: border-box; padding: 4px;
  max-height: 220px; overflow: auto; border: 1px solid var(--line); border-radius: 10px;
  background: var(--paper); color: var(--ink); box-shadow: var(--shadow); font-size: 13px;
  -webkit-app-region: no-drag;
}
.combo-option {
  display: flex; align-items: center; gap: 8px; width: 100%; height: 32px; padding: 0 8px;
  border-radius: 7px; text-align: left; color: var(--ink);
}
.combo-option:hover, .combo-option.active { background: var(--hover) }
.combo-option[aria-selected='true'] { color: var(--accent) }
.combo-option.create { color: var(--accent) }
.combo-option svg { width: 14px; height: 14px; flex: none; color: var(--secondary) }
.combo-option.create svg, .combo-option .combo-check { color: var(--accent) }
.combo-check { margin-left: auto; width: 14px; height: 14px }
.combo-empty { padding: 8px; color: var(--muted); font-size: 12px }
</style>
