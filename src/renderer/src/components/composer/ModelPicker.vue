<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { Check, ChevronDown, ChevronRight, SlidersHorizontal } from 'lucide-vue-next'
import type { ModelConfig } from '../../../../shared/types'
import { contextWindows, DEFAULT_CONTEXT_WINDOW, sessionContext } from '../../../../shared/context-window'
import { api, cleanError, manage, model, panel, toast } from '@/stores/browser'
import { brandKind, brandMark } from '../icons/brand/marks'
import GenericMark from '../icons/brand/GenericMark.vue'
import UiPopover from '../ui/UiPopover.vue'

defineProps<{ disabled: boolean }>()
const open = defineModel<boolean>('open', { required: true })
const thinking = defineModel<string>('thinking', { required: true })
const contextWindow = defineModel<number>('contextWindow', { required: true })
const trigger = ref<HTMLButtonElement | null>(null)
const list = ref<HTMLElement | null>(null)
const services = shallowRef<ModelConfig[]>([])
const switching = ref(false)

function describe(config: ModelConfig, modelId = config.model) {
  const name = config.name || modelId
  return {
    id: config.id,
    modelId,
    name,
    label: name === modelId ? name : `${name} / ${modelId}`,
    mark: brandMark(brandKind(modelId)) ?? brandMark(brandKind(name))
  }
}
const current = computed(() => model.value && describe(model.value))
const choices = computed(() => {
  const active = current.value
  const items = services.value.flatMap(config => (config.models ?? [config.model])
    .filter(id => !active || config.id !== active.id || id !== active.modelId)
    .map(id => describe(config, id)))
  return active ? [active, ...items] : items
})

watch(open, async (visible, _, onCleanup) => {
  if (!visible) return
  let stale = false
  onCleanup(() => { stale = true })
  await nextTick()
  list.value?.querySelector('button')?.focus({ preventScroll: true })
  try {
    const configs = await api.providers()
    if (!stale) services.value = configs
  } catch (error) { if (!stale) toast(cleanError(error)) }
})

async function choose(item: ReturnType<typeof describe>) {
  if (switching.value || !item.id) return
  if (item === current.value) {
    open.value = false
    trigger.value?.focus()
    return
  }
  switching.value = true
  try {
    model.value = await api.activateProvider(item.id, item.modelId)
    open.value = false
  } catch (error) { toast(cleanError(error)) }
  finally { switching.value = false }
}

const levelNames: Record<string, string> = {
  off: '关闭', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '极高'
}
const levels = ref<string[]>([])
watch([model, panel], async ([config, visible], _, onCleanup) => {
  levels.value = []
  if (!visible || !config || !['openai', 'anthropic'].includes(config.provider)) return
  let stale = false
  onCleanup(() => { stale = true })
  try {
    const available = await api.levels()
    if (!stale) levels.value = available
  } catch (error) { if (!stale) toast(cleanError(error)) }
}, { immediate: true })
watch([levels, thinking], ([available, level]) => {
  if (!available.length || available.includes(level)) return
  const order = Object.keys(levelNames)
  const lower = order.slice(0, Math.max(0, order.indexOf(level))).reverse()
  const next = lower.find(item => available.includes(item)) ?? available[0]
  thinking.value = next
  toast(`思考强度已调整为${levelNames[next] ?? next}`)
})

const limit = computed(() => model.value?.contextWindow ?? DEFAULT_CONTEXT_WINDOW)
const windows = computed(() => contextWindows(limit.value))
const windowLabel = (value: number) => value === limit.value ? `默认（${value / 1000}K）` : `${value / 1000}K`
watch([contextWindow, limit], ([value, max]) => {
  const next = sessionContext(value, max)
  if (next !== value) contextWindow.value = next
}, { immediate: true })
</script>

<template>
  <button ref="trigger" class="row trigger" type="button" :disabled="disabled || switching"
    :title="current ? `模型与设置 · ${current.label}` : '选择模型'" :aria-expanded="open" aria-haspopup="dialog" @click="open = !open">
    <component :is="current.mark" v-if="current?.mark" class="mark" />
    <GenericMark v-else-if="current" :name="current.name" class="mark" />
    <span class="clip">{{ current?.label ?? '选择模型' }}</span><ChevronDown class="arrow" />
  </button>
  <UiPopover v-model:open="open" :anchor="trigger" :max-height="380" :gap="6">
    <div class="picker" role="dialog" aria-label="模型与设置">
      <div ref="list" class="models" v-if="choices.length">
        <button v-for="item in choices" :key="`${item.id}:${item.modelId}`" class="row item" type="button"
          :title="item.label" :disabled="switching" :aria-pressed="item === current" @click="choose(item)">
          <component :is="item.mark" v-if="item.mark" class="mark" />
          <GenericMark v-else :name="item.name" class="mark" />
          <span class="clip">{{ item.label }}</span>
          <Check v-if="item === current" class="check" />
        </button>
      </div>
      <div v-if="current" class="settings">
        <label class="row item setting" :title="levels.length <= 1 ? '此模型不支持调整思考强度' : undefined">
          思考强度<span class="spacer" />
          <span class="value">{{ levels.length > 1 ? levelNames[thinking] ?? thinking : '默认' }}</span>
          <ChevronRight class="arrow" />
          <select v-model="thinking" aria-label="思考强度" :disabled="levels.length <= 1">
            <option v-for="level in levels" :key="level" :value="level">{{ levelNames[level] ?? level }}</option>
          </select>
        </label>
        <label class="row item setting" :title="!windows.length ? '请在模型设置中确认上下文上限，最低为 64K' : '仅影响本会话的后续请求'">
          上下文窗口<span class="spacer" />
          <span class="value">{{ windows.length ? windowLabel(contextWindow) : '需更新配置' }}</span>
          <ChevronRight class="arrow" />
          <select v-model="contextWindow" aria-label="上下文窗口" :disabled="windows.length <= 1">
            <option v-for="size in windows" :key="size" :value="size">{{ windowLabel(size) }}</option>
          </select>
        </label>
      </div>
      <div class="configure">
        <button class="row item" type="button" @click="open = false; manage('settings', 'model')">
          <SlidersHorizontal />配置自定义模型…
        </button>
      </div>
    </div>
  </UiPopover>
</template>

<style scoped>
.trigger { max-width:60%; min-width:0; height:32px; padding:0 10px; border-radius:8px; font-size:13px; color:var(--secondary) }
.trigger:hover,.trigger[aria-expanded=true] { color:var(--ink); background:var(--hover) }
.trigger .mark { width:16px; height:16px }
.arrow { width:14px; height:14px; color:var(--muted) }
.picker { width:318px; font-size:14px; line-height:1.4 }
.models,.settings,.configure { padding:4px }
.models { max-height:224px; overflow:auto; overscroll-behavior:contain }
.settings,.configure { border-top:1px solid var(--line) }
.item { width:100%; height:36px; padding:0 10px; text-align:left; border-radius:8px; gap:8px }
.item:where(:hover:not(:disabled,:has(select:disabled))) { background:var(--hover) }
.item[aria-pressed=true] { color:var(--accent); background:var(--tint) }
.item:focus-visible,.setting:has(select:focus-visible) { outline:2px solid var(--focus); outline-offset:-2px }
.mark { width:20px; height:20px }
.check { margin-left:auto; width:15px; height:15px; stroke-width:2.4 }
.setting { position:relative; padding-left:12px }
.setting:has(select:disabled) { opacity:.42 }
.setting select { position:absolute; inset:0; width:100%; height:100%; opacity:0 }
.setting select:disabled { cursor:default }
.value { color:var(--accent); font-size:13px }
.configure svg { color:var(--muted); width:16px; height:16px }
</style>
