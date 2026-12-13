<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { onClickOutside } from '@vueuse/core'
import type { MenuOption } from './types'
import { useAnchoredPop } from './useAnchoredPop'

const props = defineProps<{
  options: MenuOption[]
}>()

const emit = defineEmits<{
  select: [key: string | number]
}>()

const open = ref(false)
const triggerRef = ref<HTMLElement | null>(null)
const popRef = ref<HTMLElement | null>(null)
const { style: popStyle, prepare } = useAnchoredPop(open, triggerRef, popRef, () => false)

onClickOutside(
  triggerRef,
  () => {
    open.value = false
  },
  { ignore: [popRef] }
)

function toggle(): void {
  if (!open.value) prepare()
  open.value = !open.value
}

/** 菜单开着时只要页面滚动就收起：贴着锚点重定位在长列表里会飘到屏幕边缘。 */
function closeOnScroll(): void {
  open.value = false
}

onBeforeUnmount(() => window.removeEventListener('scroll', closeOnScroll, true))

watch(open, (value) => {
  if (value) window.addEventListener('scroll', closeOnScroll, true)
  else window.removeEventListener('scroll', closeOnScroll, true)
})

function choose(option: MenuOption): void {
  if (option.type === 'divider') return
  emit('select', option.key)
  open.value = false
}
</script>

<template>
  <div ref="triggerRef" class="menu-trigger" @click="toggle">
    <slot />
    <Teleport to="body">
      <div v-if="open" ref="popRef" class="menu-pop ec-stage" role="menu" :style="popStyle" @click.stop>
        <template v-for="option in props.options" :key="option.key">
          <div v-if="option.type === 'divider'" class="divider" role="separator" />
          <button
            v-else
            type="button"
            class="item"
            :class="{ danger: option.danger }"
            role="menuitem"
            @click="choose(option)"
          >
            <component :is="option.icon" v-if="option.icon" class="item-icon" :stroke-width="1.6" />
            <span class="item-label">{{ option.label }}</span>
            <span v-if="option.hint" class="item-hint">{{ option.hint }}</span>
          </button>
        </template>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.menu-trigger {
  display: inline-flex;
  max-width: 100%;
}

.menu-pop {
  box-sizing: border-box;
  min-width: 212px;
  overflow: auto;
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-elevated);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.18);
}

.item {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 9px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 13.5px;
  line-height: 1.25;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}

.item-icon {
  display: inline-flex;
  width: 16px;
  height: 16px;
  flex: none;
  color: var(--ec-fg-muted);
}

.item-label {
  min-width: 0;
  flex: 1;
}

.item-hint {
  flex: none;
  font-size: 11px;
  color: var(--ec-fg-muted);
}

.item:hover {
  background: var(--surface-hover);
}

.item.danger {
  color: var(--error);
}

.item.danger:hover {
  background: color-mix(in srgb, var(--error) 12%, transparent);
}

.divider {
  height: 1px;
  margin: 5px 4px;
  background: var(--border);
}

.item.danger .item-icon {
  color: inherit;
}
</style>
