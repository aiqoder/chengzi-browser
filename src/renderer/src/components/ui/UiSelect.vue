<script setup lang="ts">
import { computed, nextTick, ref, watch, type Component } from 'vue'
import { brandKind, brandMark } from '@/components/icons/brand/marks'
import CheckMarkIcon from '@/components/icons/CheckMarkIcon.vue'
import ChevronDownIcon from '@/components/icons/ChevronDownIcon.vue'
import PlusIcon from '@/components/icons/PlusIcon.vue'
import SearchIcon from '@/components/icons/SearchIcon.vue'
import XIcon from '@/components/icons/XIcon.vue'
import { onClickOutside } from '@vueuse/core'
import type { SelectOption } from './types'
import UiAvatar from './UiAvatar.vue'
import { useAnchoredPop } from './useAnchoredPop'
import { loadPinyin, normalizeForMatch, pinyinIndexOf, type PinyinFn } from '@/lib/fuzzyMatch'

const props = withDefaults(
  defineProps<{
    modelValue: string | number | null
    options: SelectOption[]
    placeholder?: string
    disabled?: boolean
    size?: 'small' | 'medium'
    variant?: 'field' | 'ghost'
    clearable?: boolean
    /**
     * 未选中时只显示一个「+」，不显示占位文字、也不显示下拉箭头。
     * 用于「+ 选智能体」这类入口：默认状态保持极简，点开才选。
     */
    compactEmpty?: boolean
    /**
     * 收窄模式：有官方标记时把触发表砍到只剩一个小图标（文字和箭头都藏起来）。
     * 只影响触发按钮，下拉面板仍显示完整文案。由外层按容器宽度决定是否开启。
     */
    condensed?: boolean
    /**
     * 模糊搜索：选项数达到阈值时，下拉面板顶部出现搜索框。
     * 支持文案 / 路径子串，以及中文的拼音全拼和首字母（词库按需加载）。
     * 传 true 用默认阈值，传数字自定义阈值。
     */
    searchable?: boolean | number
    /** 搜索框占位文案；默认「搜索…」，带拼音的场景可以提示一句。 */
    searchPlaceholder?: string
  }>(),
  {
    placeholder: '请选择',
    disabled: false,
    size: 'medium',
    variant: 'field',
    clearable: false,
    compactEmpty: false,
    condensed: false,
    searchable: false,
    searchPlaceholder: '搜索…'
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: string | number]
  clear: []
}>()

const open = ref(false)
const triggerRef = ref<HTMLElement | null>(null)
const popRef = ref<HTMLElement | null>(null)
const { style: popStyle, prepare } = useAnchoredPop(
  open,
  triggerRef,
  popRef,
  () => props.variant === 'field'
)

onClickOutside(
  triggerRef,
  () => {
    open.value = false
  },
  { ignore: [popRef] }
)

const unavailable = computed(() => props.disabled || props.options.length === 0)
const selected = computed(
  () => props.options.find((option) => option.value === props.modelValue) ?? null
)
const showClear = computed(() => props.clearable && selected.value !== null && !props.disabled)
/** 极简空态：只有「+」，不摆占位文字和箭头。 */
const iconOnly = computed(() => props.compactEmpty && selected.value === null)

/**
 * 选中项的官方标记：只认选项显式给出的 brand，在它上面做关键字检测。
 * 不给 brand 的普通选择器不会凭空冒出厂商图标。
 */
const selectedMark = computed(() => {
  const hit = selected.value
  if (!hit?.brand) return null
  return brandMark(brandKind(hit.brand))
})
/** 收窄且认得出官方标记：触发表只留那个小图标。 */
const showCondensedIcon = computed(
  () => props.condensed && selectedMark.value !== null && selected.value !== null
)

watch(unavailable, (value) => {
  if (value) open.value = false
})

function toggle(): void {
  if (unavailable.value) return
  if (!open.value) prepare()
  open.value = !open.value
}

function pick(option: SelectOption): void {
  if (option.disabled) return
  emit('update:modelValue', option.value)
  open.value = false
}

/** 选项的官方标记：有头像或没显式 brand 时都不显示。 */
function optionMark(option: SelectOption): Component | null {
  return option.avatar === undefined && option.brand ? brandMark(brandKind(option.brand)) : null
}

function onClear(): void {
  open.value = false
  emit('clear')
}

// ---- 下拉面板内搜索 ----
/** searchable 的默认阈值：选项超过这个数才值得摆一个搜索框。 */
const SEARCH_THRESHOLD = 10

const searchOn = computed(() => {
  const flag = props.searchable
  const threshold = typeof flag === 'number' ? flag : SEARCH_THRESHOLD
  if (flag === false) return false
  // 分隔项 / pinned 动作项不参与计数：真正待选的实际条目超过阈值才开启。
  const real = props.options.filter((option) => !option.divided && !option.pinned).length
  return real > threshold
})

const query = ref('')
const searchRef = ref<HTMLInputElement | null>(null)
/** 词库还没到位时只按文案匹配；加载完成后递增它，让过滤结果跟着补上拼音命中。 */
const pinyinReady = ref(0)
let pinyin: PinyinFn | null = null

async function ensurePinyin(): Promise<void> {
  if (pinyin) return
  const fn = await loadPinyin()
  if (!fn || pinyin) return
  pinyin = fn
  pinyinReady.value += 1
}

function matches(option: SelectOption, keyword: string): boolean {
  if (!keyword) return true
  const label = normalizeForMatch(option.label)
  // 路径等完整文案也参与，敲「src」能命中 /proj/src。
  const title = normalizeForMatch(option.title || '')
  if (label.includes(keyword) || title.includes(keyword)) return true
  const index = pinyinIndexOf(`${option.label} ${option.title || ''}`, pinyin)
  if (!index) return false
  return index.full.includes(keyword) || index.initials.includes(keyword)
}

const visibleOptions = computed(() => {
  // 读一次 pinyinReady，词库加载完成后这个 computed 自动重算。
  void pinyinReady.value
  if (!searchOn.value) return props.options
  const keyword = normalizeForMatch(query.value)
  if (!keyword) return props.options
  // pinned（如「新建项目…」）始终留在末尾，搜不到项目时也能直接建一个。
  return props.options.filter((option) => option.pinned || matches(option, keyword))
})

/** 搜索框有内容时，分组之间的分隔线不再有意义，样式里按 has-query 隐藏。 */
const hasQuery = computed(() => normalizeForMatch(query.value).length > 0)

/** 搜不到任何真实选项时给出空态；pinned 动作项不算命中。 */
const noMatch = computed(
  () => searchOn.value && hasQuery.value && visibleOptions.value.every((option) => option.pinned)
)

watch(open, async (value) => {
  // 每次展开都清空上一次的关键字；搜索开启时把焦点放进搜索框。
  query.value = ''
  if (!value) return
  if (!searchOn.value) return
  await nextTick()
  searchRef.value?.focus()
  void ensurePinyin()
})

watch(searchOn, (value) => {
  if (value && open.value) void ensurePinyin()
})

/** 搜索框里按回车直接选中第一条可见选项，省一次点击。 */
function onSearchKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape') {
    event.stopPropagation()
    open.value = false
    return
  }
  if (event.key !== 'Enter') return
  event.preventDefault()
  const first = visibleOptions.value.find((option) => !option.disabled && !option.divided)
  if (first) pick(first)
}
</script>

<template>
  <div ref="triggerRef" class="ui-select" :class="[size, variant, { open, disabled: unavailable }]">
    <button
      type="button"
      class="trigger"
      :class="{ 'has-clear': showClear, 'icon-only': iconOnly || showCondensedIcon }"
      :disabled="unavailable"
      :title="
        iconOnly || showCondensedIcon
          ? selected?.title || selected?.label || placeholder
          : undefined
      "
      :aria-label="iconOnly || showCondensedIcon ? selected?.label || placeholder : undefined"
      :aria-expanded="open"
      aria-haspopup="listbox"
      @click="toggle"
    >
      <template v-if="iconOnly">
        <PlusIcon class="plus" />
      </template>
      <template v-else-if="showCondensedIcon">
        <component :is="selectedMark" class="condensed-mark" />
      </template>
      <template v-else>
        <span class="label" :class="{ placeholder: !selected }">
          <UiAvatar
            v-if="selected && selected.avatar !== undefined"
            :name="selected.label"
            :image="selected.avatar"
          />
          <!-- 认得出厂商时先摆官方小图标，再跟文案；头像优先，避免两个标记并排。 -->
          <component
            :is="selectedMark"
            v-else-if="selectedMark"
            class="trigger-mark"
            aria-hidden="true"
          />
          <span class="label-text">{{ selected?.label || placeholder }}</span>
        </span>
        <ChevronDownIcon class="chevron" />
      </template>
    </button>
    <button
      v-if="showClear"
      type="button"
      class="clear"
      aria-label="清除"
      title="清除已选内容"
      @click="onClear"
    >
      <XIcon />
    </button>
    <Teleport to="body">
      <div
        v-if="open"
        ref="popRef"
        class="select-pop"
        :class="{ 'has-query': hasQuery }"
        role="listbox"
        :style="popStyle"
      >
        <!-- 选项多时才出现搜索框：支持文案 / 路径子串与中文拼音（全拼、首字母） -->
        <div v-if="searchOn" class="select-search">
          <SearchIcon class="select-search__icon" />
          <input
            ref="searchRef"
            v-model="query"
            type="text"
            class="select-search__input"
            :placeholder="searchPlaceholder"
            spellcheck="false"
            autocomplete="off"
            @keydown="onSearchKeydown"
          />
          <button
            v-if="query"
            type="button"
            class="select-search__clear"
            aria-label="清空搜索"
            title="清空搜索"
            @click="query = ''"
          >
            <XIcon />
          </button>
        </div>
        <button
          v-for="option in visibleOptions"
          :key="`${typeof option.value}:${option.value}`"
          type="button"
          role="option"
          class="select-opt"
          :class="{ on: option.value === modelValue && !option.divided, divided: option.divided }"
          :title="option.title"
          :aria-selected="option.value === modelValue && !option.divided"
          :disabled="option.disabled"
          @click="pick(option)"
        >
          <UiAvatar
            v-if="option.avatar !== undefined"
            :name="option.label"
            :image="option.avatar"
          />
          <component
            :is="optionMark(option)"
            v-else-if="optionMark(option)"
            class="opt-mark"
            aria-hidden="true"
          />
          <span class="opt-label">{{ option.label }}</span>
          <CheckMarkIcon v-if="option.value === modelValue && !option.divided" class="check" />
        </button>
        <p v-if="noMatch" class="select-empty">没有匹配的项目</p>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.ui-select {
  position: relative;
  display: block;
  width: 100%;
  min-width: 0;
  max-width: 100%;
}

.ui-select.ghost {
  display: inline-block;
  width: fit-content;
  max-width: 100%;
}

.trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.ui-select.ghost .trigger {
  width: auto;
}

.ui-select.ghost .label {
  flex: 0 1 auto;
}

.ui-select.ghost.small .trigger {
  min-height: 28px;
  padding: 2px 8px;
  font-size: var(--ec-text-meta);
}

.ui-select.ghost.medium .trigger {
  min-height: 32px;
  padding: 4px 10px;
  font-size: var(--ec-text-body);
}

.ui-select.field .trigger {
  border: 1px solid var(--ec-field-border);
  border-radius: 10px;
  background: var(--ec-field);
  color: var(--text);
}

.ui-select.field.small .trigger {
  min-height: 32px;
  padding: 6px 10px;
  font-size: var(--ec-text-body);
}

.ui-select.field.medium .trigger {
  min-height: 40px;
  padding: 10px 12px;
  font-size: var(--ec-text-body);
}

.ui-select:not(.disabled) .trigger:hover,
.ui-select.open .trigger {
  color: var(--text);
  background: var(--surface-hover);
}

.ui-select.field:not(.disabled) .trigger:hover,
.ui-select.field.open .trigger {
  background: var(--ec-field);
  border-color: color-mix(in srgb, var(--ec-fg) 48%, transparent);
}

.trigger:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.label {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.label-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.label.placeholder {
  color: var(--text-dim);
}

.trigger.has-clear .label {
  margin-right: 22px;
}

/* 极简空态：只有一个「+」，和同一行里的图标按钮同尺寸便于对齐。
   选择器要压过 .ui-select.ghost.medium .trigger 的 min-height/padding。 */
.ui-select.ghost.medium .trigger.icon-only {
  width: 28px;
  height: 28px;
  min-height: 28px;
  padding: 0;
  justify-content: center;
}

.trigger.icon-only .plus {
  width: 18px;
  height: 18px;
}

/* 收窄到只剩官方标记：和「+」同尺寸，好落在一行图标按钮里对齐。 */
.trigger.icon-only .condensed-mark {
  width: 18px;
  height: 18px;
}

.trigger-mark {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}

.opt-mark {
  width: 20px;
  height: 20px;
  flex-shrink: 0;
}

.clear {
  position: absolute;
  top: 50%;
  right: 32px;
  z-index: 1;
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--text-muted);
  transform: translateY(-50%);
  cursor: pointer;
}

.ui-select.field.small .clear,
.ui-select.ghost.small .clear {
  right: 30px;
}

.clear:hover {
  background: var(--surface-hover);
  color: var(--text);
}

.clear svg {
  width: 10px;
  height: 10px;
}

.chevron {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  opacity: 0.72;
  transition: transform 0.16s ease;
}

.ui-select.open .chevron {
  transform: rotate(180deg);
}

.ui-select.disabled .trigger {
  opacity: 0.45;
  cursor: not-allowed;
}

.select-pop {
  box-sizing: border-box;
  overflow: auto;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-elevated);
  box-shadow: var(--shadow);
}

.select-opt {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: var(--ec-text-body);
  text-align: left;
  cursor: pointer;
}

.select-opt.divided {
  margin-top: 5px;
}

.select-opt.divided::before {
  content: '';
  position: absolute;
  top: -5px;
  right: 6px;
  left: 6px;
  height: 1px;
  background: var(--border);
}

.select-opt:hover:not(:disabled) {
  background: var(--surface-hover);
}

.select-opt.on {
  background: var(--accent-soft);
  color: var(--accent);
}

.select-opt:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.opt-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.check {
  width: 15px;
  height: 15px;
  flex-shrink: 0;
  color: var(--accent);
}

/* 顶部搜索框：和选项同宽，吸在面板顶部，滚动选项时不跟着走 */
.select-search {
  position: sticky;
  top: -4px;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 150px;
  margin: -4px -4px 4px;
  padding: 6px 8px 6px 10px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-elevated);
}

.select-search__icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  color: var(--text-muted);
}

.select-search__input {
  flex: 1;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: var(--ec-text-meta);
  outline: none;
}

.select-search__input::placeholder {
  color: var(--text-dim);
}

.select-search__clear {
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}

.select-search__clear:hover {
  background: var(--surface-hover);
  color: var(--text);
}

.select-search__clear svg {
  width: 10px;
  height: 10px;
}

/* 搜索有内容时选项已重新排序，原先表达「分组边界」的分隔线会误导 */
.select-pop.has-query .select-opt.divided {
  margin-top: 0;
}

.select-pop.has-query .select-opt.divided::before {
  display: none;
}

.select-empty {
  margin: 0;
  padding: 10px;
  color: var(--text-dim);
  font-size: var(--ec-text-meta);
  text-align: center;
}
</style>
