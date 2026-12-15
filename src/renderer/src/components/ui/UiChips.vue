<script setup lang="ts">
/**
 * 快捷选项胶囊组：用于上下文窗口、最大输出这类“数值可手填、也常按档位选”的字段。
 *
 * 只负责展示与选中，不处理数值钳制；调用方决定哪些档位可用。
 */
withDefaults(
  defineProps<{
    modelValue?: string | number
    options: { value: string | number; label: string }[]
    disabled?: boolean
    ariaLabel?: string
  }>(),
  { modelValue: undefined, disabled: false, ariaLabel: undefined }
)

defineEmits<{ 'update:modelValue': [value: string | number] }>()
</script>

<template>
  <div class="ui-chips" role="group" :aria-label="ariaLabel">
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      class="ui-chip"
      :aria-pressed="String(option.value) === String(modelValue)"
      :disabled="disabled"
      @click="$emit('update:modelValue', option.value)"
    >
      {{ option.label }}
    </button>
  </div>
</template>

<style scoped>
.ui-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.ui-chip {
  border: 1px solid var(--ec-field-border);
  border-radius: 999px;
  background: transparent;
  color: var(--ec-fg-muted);
  padding: 3px 12px;
  font-size: var(--ec-text-meta, 12px);
  line-height: 1.5;
  white-space: nowrap;
  transition: background 0.12s, border-color 0.12s, color 0.12s;
}

.ui-chip:hover:not(:disabled) {
  background: var(--surface-hover);
  color: var(--ec-fg);
}

.ui-chip[aria-pressed='true'] {
  border-color: var(--ec-accent);
  background: var(--accent-soft);
  color: var(--ec-accent);
  font-weight: 500;
}

.ui-chip:focus-visible {
  outline: 2px solid var(--ec-accent);
  outline-offset: 1px;
}

.ui-chip:disabled {
  opacity: 0.4;
  cursor: default;
}
</style>
