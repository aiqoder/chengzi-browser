<script setup lang="ts">
/**
 * 输入框 + 快捷档位。用于上下文窗口、最大输出这类数值字段：
 * 手填保持精确，常见档位点一下就填进去，当前值命中档位时高亮。
 */
import { computed } from 'vue'
import UiChips from './UiChips.vue'
import UiField from './UiField.vue'

const props = withDefaults(
  defineProps<{
    modelValue?: string | number
    presets: { value: number; label: string }[]
    min?: number
    max?: number
    placeholder?: string
    ariaLabel?: string
  }>(),
  { modelValue: undefined, min: undefined, max: undefined, placeholder: undefined, ariaLabel: undefined }
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const text = computed(() => props.modelValue === undefined || props.modelValue === '' ? '' : String(props.modelValue))
const numeric = computed(() => Number(text.value) || undefined)
</script>

<template>
  <div class="preset-field">
    <UiField
      type="number" :min="min" :max="max" :step="1" :model-value="text"
      :placeholder="placeholder" :aria-label="ariaLabel"
      @update:model-value="emit('update:modelValue', $event)"
    />
    <UiChips
      :model-value="numeric"
      :options="presets"
      :aria-label="ariaLabel ? `${ariaLabel}快捷档位` : undefined"
      @update:model-value="emit('update:modelValue', String($event))"
    />
  </div>
</template>

<style scoped>
.preset-field {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
</style>
