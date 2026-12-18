<script setup lang="ts">
import { canAssist, isTemporaryPage } from '../../../shared/addresses'
/**
 * 标签页右键菜单。用 Popover API 贴在点击位置，避免被标签栏裁掉；
 * 关闭相关动作改在主进程批量处理，这里只发动作。
 */
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { FolderPlus, FolderInput, FolderOutput, Copy, Plus, RotateCw, Sparkles, Volume2, VolumeX, X } from 'lucide-vue-next'
import type { BrowserAction, Tab } from '../../../shared/types'
import { act, state } from '@/stores/browser'

const props = defineProps<{ tab: Tab; index: number; x: number; y: number }>()
const emit = defineEmits<{ close: []; assist: [id: string] }>()
const el = ref<HTMLElement>()
const total = computed(() => state.value.tabs.length)

function run(action: BrowserAction) {
  emit('close')
  void act(action)
}
const availableGroups = computed(() => state.value.groups.filter(g => !g.ai && g.id !== props.tab.groupId))
function assist() {
  emit('close')
  emit('assist', props.tab.id)
}
function dismiss() {
  emit('close')
}
function outside(event: Event) {
  if (!el.value?.contains(event.target as Node)) dismiss()
}
function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    dismiss()
  }
}

onMounted(async () => {
  await nextTick()
  const node = el.value
  if (!node) return
  node.showPopover()
  const width = node.offsetWidth
  const height = node.offsetHeight
  node.style.left = `${Math.max(8, Math.min(props.x, innerWidth - width - 8))}px`
  node.style.top = `${Math.max(8, Math.min(props.y, innerHeight - height - 8))}px`
  node.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
  window.addEventListener('pointerdown', outside, true)
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('blur', dismiss)
  window.addEventListener('resize', dismiss)
  window.addEventListener('scroll', outside, true)
})
onUnmounted(() => {
  window.removeEventListener('pointerdown', outside, true)
  window.removeEventListener('keydown', onKey, true)
  window.removeEventListener('blur', dismiss)
  window.removeEventListener('resize', dismiss)
  window.removeEventListener('scroll', outside, true)
  el.value?.hidePopover()
})
</script>

<template>
  <div ref="el" popover="manual" class="tab-menu" role="menu" aria-label="标签页操作">
    <button class="row" role="menuitem" @click="run({ type: 'open', after: tab.id })">
      <Plus />在右侧新增标签页
    </button>
    <button class="row" role="menuitem" :disabled="tab.locked || !!tab.error || !canAssist(tab.url)" @click="assist">
      <Sparkles />让 AI 操作此页
    </button>
    <button class="row" role="menuitem" :disabled="tab.locked || !tab.url || !!tab.page" @click="run({ type: 'reload', id: tab.id })">
      <RotateCw />重新加载
    </button>
    <button class="row" role="menuitem" :disabled="tab.locked || !!tab.page || isTemporaryPage(tab.url)" @click="run({ type: 'duplicate', id: tab.id })">
      <Copy />复制
    </button>
    <button class="row" role="menuitem" :disabled="tab.locked || !tab.url || !!tab.page || isTemporaryPage(tab.url)"
      @click="run({ type: 'mute', id: tab.id, muted: !tab.muted })">
      <VolumeX v-if="tab.muted" /><Volume2 v-else />{{ tab.muted ? '取消网站静音' : '将网站静音' }}
    </button>
    <hr>
    <button class="row" role="menuitem" :disabled="tab.locked" @click="run({ type: 'close', id: tab.id })"><X />关闭</button>
    <button class="row" role="menuitem" @click="run({ type: 'close-others', id: tab.id })"><X />关闭其他标签页</button>
    <button class="row" role="menuitem" :disabled="index >= total - 1" @click="run({ type: 'close-right', id: tab.id })">
      <X />关闭右侧标签页
    </button>
    <button class="row" role="menuitem" :disabled="index <= 0" @click="run({ type: 'close-left', id: tab.id })">
      <X />关闭左侧标签页
    </button>
    <hr>
    <button class="row" role="menuitem" :disabled="tab.locked" @click="run({ type: 'group-tab', id: tab.id })">
      <FolderPlus />新建标签页组
    </button>
    <button v-for="group in availableGroups" :key="group.id" class="row" role="menuitem" :disabled="tab.locked"
      @click="run({ type: 'group-tab', id: tab.id, groupId: group.id })">
      <FolderInput /><span class="clip">加入「{{ group.title }}」</span>
    </button>
    <button v-if="tab.groupId" class="row" role="menuitem" :disabled="tab.locked" @click="run({ type: 'ungroup-tab', id: tab.id })">
      <FolderOutput />移出标签页组
    </button>
  </div>
</template>

<style scoped>
.tab-menu {
  max-height: calc(100vh - 16px); overflow-y: auto; position: fixed; inset: auto; margin: 0; width: 216px; padding: 6px;
  border: 1px solid var(--line); border-radius: 14px; background: var(--paper); color: var(--ink);
  box-shadow: 0 2px 6px #0002, 0 12px 32px #0002; font-size: 13px;
}
.tab-menu button { width: 100%; padding: 0 10px; gap: 10px; height: 34px; border-radius: 8px; text-align: left }
.tab-menu button:not(:disabled):hover { background: var(--hover) }
.tab-menu button:focus-visible { background: var(--tint); outline: none }
.tab-menu button:disabled { color: var(--muted); cursor: default }
.tab-menu svg { width: 15px; height: 15px; flex: none; color: var(--secondary) }
.tab-menu hr { border: 0; border-top: 1px solid var(--line); margin: 5px -6px }
</style>
