<script setup lang="ts">
/**
 * 浮层里的一行设置：点击后在侧旁打开二级弹窗选择档位。
 *
 * 不用原生 <select>：原生下拉在自定义浮层里层级和主题都不受控。
 * 不用行内展开：嵌套弹窗避免撑高一级菜单，也和模型列表的选择手感一致。
 */
import { computed, nextTick, ref, watch } from 'vue'
import { Check, ChevronRight } from 'lucide-vue-next'
import UiPopover from '../ui/UiPopover.vue'

const props = withDefaults(
  defineProps<{
    label: string
    modelValue?: string | number
    options: { value: string | number; label: string }[]
    placeholder?: string
    disabled?: boolean
    title?: string
  }>(),
  { modelValue: undefined, placeholder: '默认', disabled: false, title: undefined }
)

const emit = defineEmits<{
  'update:modelValue': [value: string | number]
}>()

const open = ref(false)
const trigger = ref<HTMLButtonElement | null>(null)
const list = ref<HTMLElement | null>(null)
const current = computed(() =>
  props.options.find(option => String(option.value) === String(props.modelValue))?.label ?? props.placeholder)

watch(() => props.disabled, value => { if (value) open.value = false })
watch(open, async visible => {
  if (!visible) return
  await nextTick()
  const selected = list.value?.querySelector<HTMLButtonElement>('button[aria-selected="true"]')
    ?? list.value?.querySelector('button')
  selected?.focus({ preventScroll: true })
  selected?.scrollIntoView({ block: 'nearest' })
})

function pick(value: string | number) {
  emit('update:modelValue', value)
  open.value = false
  trigger.value?.focus({ preventScroll: true })
}
</script>

<template>
  <div class="setting" :data-open="open || undefined">
    <button
      ref="trigger" type="button" class="row trigger" :title="title" :disabled="disabled"
      :aria-expanded="open" aria-haspopup="listbox" @click="open = !open"
    >
      <span class="name">{{ label }}</span>
      <span class="spacer" />
      <span class="value">{{ current }}</span>
      <ChevronRight class="arrow" />
    </button>
    <UiPopover v-model:open="open" :anchor="trigger" compact :max-height="280" :max-width="220" :z-index="4100" :gap="4">
      <div ref="list" class="choices" role="listbox" :aria-label="label">
        <button
          v-for="option in options" :key="String(option.value)" type="button" class="row choice"
          role="option" :aria-selected="String(option.value) === String(modelValue)"
          @click="pick(option.value)"
        >
          <span class="clip">{{ option.label }}</span>
          <Check v-if="String(option.value) === String(modelValue)" class="check" />
        </button>
      </div>
    </UiPopover>
  </div>
</template>

<style scoped>
.setting {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.trigger {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 36px;
  padding: 0 10px 0 12px;
  border-radius: 8px;
  color: var(--ec-fg);
  font-size: 14px;
  text-align: left;
}

.trigger:hover:not(:disabled),
.setting[data-open] .trigger {
  background: var(--surface-hover);
}

.trigger:disabled {
  opacity: 0.42;
  cursor: default;
}

.trigger:focus-visible {
  outline: 2px solid var(--ec-accent);
  outline-offset: -2px;
}

.name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.spacer {
  flex: 1;
}

.value {
  color: var(--ec-accent);
  font-size: 13px;
  white-space: nowrap;
}

.arrow {
  width: 14px;
  height: 14px;
  color: var(--ec-fg-muted);
}

.choices {
  min-width: 132px;
  padding: 4px;
  font-size: 14px;
  line-height: 1.4;
}

.choice {
  width: 100%;
  height: 36px;
  padding: 0 10px;
  gap: 8px;
  border-radius: 8px;
  text-align: left;
}

.choice:hover {
  background: var(--surface-hover);
}

.choice[aria-selected='true'] {
  color: var(--ec-accent);
  background: var(--accent-soft);
}

.choice:focus-visible {
  outline: 2px solid var(--ec-accent);
  outline-offset: -2px;
}

.clip {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.check {
  margin-left: auto;
  width: 15px;
  height: 15px;
  stroke-width: 2.4;
  flex-shrink: 0;
}
</style>
