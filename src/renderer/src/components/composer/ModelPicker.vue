<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { Check, ChevronDown, SlidersHorizontal } from 'lucide-vue-next'
import type { ModelConfig } from '../../../../shared/types'
import {
  contextWindows, DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_OUTPUT, OUTPUT_PRESETS, sessionContext
} from '../../../../shared/context-window'
import { api, cleanError, manage, model, panel, toast } from '@/stores/browser'
import { brandKind, brandMark } from '../icons/brand/marks'
import GenericMark from '../icons/brand/GenericMark.vue'
import UiPopover from '../ui/UiPopover.vue'
import SettingChoice from './SettingChoice.vue'

const props = withDefaults(defineProps<{
  disabled: boolean
  /** pi 目录声明的上下文窗口；未配置服务上限时作默认天花板。 */
  contextLimit?: number | null
  /** pi 目录声明的最大输出；与会话窗口、服务配置取最小。 */
  outputLimit?: number | null
}>(), {
  contextLimit: null,
  outputLimit: null
})
const open = defineModel<boolean>('open', { required: true })
const thinking = defineModel<string>('thinking', { required: true })
const contextWindow = defineModel<number>('contextWindow', { required: true })
const maxOutput = defineModel<number>('maxOutput', { required: true })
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
const levelOptions = computed(() => levels.value.map(level => ({
  value: level, label: levelNames[level] ?? level
})))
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

// 服务显式配置优先；否则用 pi 目录声明；再否则默认 200K。档位与设置页同一份 CONTEXT_PRESETS。
const limit = computed(() =>
  model.value?.contextWindow ?? props.contextLimit ?? DEFAULT_CONTEXT_WINDOW)
const windows = computed(() => contextWindows(limit.value))
const sizeLabel = (value: number) => value >= 1_000_000 ? `${value / 1_000_000}M` : `${Math.round(value / 1000)}K`
// 输出档位是 2 的幂（131072 = 128K），与上下文窗口的十进制刻度分开标注。
const outputLabel = (value: number) => Number.isInteger(value / 1024) ? `${value / 1024}K` : sizeLabel(value)
const windowLabel = (value: number) => value === limit.value ? `默认（${sizeLabel(value)}）` : sizeLabel(value)
const windowOptions = computed(() => windows.value.map(size => ({ value: size, label: windowLabel(size) })))
// 最大输出受上下文窗口、会话窗口、服务配置和目录声明共同约束，取最小。
const outputCap = computed(() => Math.min(
  limit.value,
  contextWindow.value,
  model.value?.maxOutput ?? limit.value,
  props.outputLimit ?? Number.POSITIVE_INFINITY
))
const outputOptions = computed(() => {
  const sizes = new Set(OUTPUT_PRESETS.filter(size => size <= outputCap.value))
  if (maxOutput.value && maxOutput.value <= outputCap.value) sizes.add(maxOutput.value)
  return [...sizes].sort((a, b) => a - b).map(size => ({ value: size, label: outputLabel(size) }))
})
watch([contextWindow, limit], ([value, max]) => {
  const next = sessionContext(value, max)
  if (next !== value) contextWindow.value = next
}, { immediate: true })
watch([maxOutput, outputCap], ([value, cap]) => {
  const next = Math.min(value || DEFAULT_MAX_OUTPUT, cap)
  if (next !== value) maxOutput.value = next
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
        <SettingChoice label="思考强度" :model-value="thinking" :options="levelOptions"
          :disabled="levels.length <= 1"
          :title="levels.length <= 1 ? '此模型不支持调整思考强度' : undefined"
          @update:model-value="thinking = String($event)" />
        <SettingChoice label="上下文窗口" :model-value="contextWindow" :options="windowOptions"
          :disabled="windows.length <= 1"
          :title="!windows.length ? '请在模型设置中确认上下文上限，最低为 64K' : '仅影响本会话的后续请求'"
          @update:model-value="contextWindow = Number($event)" />
        <SettingChoice label="最大输出" :model-value="maxOutput" :options="outputOptions"
          :disabled="outputOptions.length <= 1"
          :title="outputOptions.length <= 1 ? '当前上下文窗口下没有可调的档位' : `仅影响本会话的后续请求，不超过上下文窗口（${windowLabel(limit)}）`"
          @update:model-value="maxOutput = Number($event)" />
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
.item:where(:hover:not(:disabled)) { background:var(--hover) }
.item[aria-pressed=true] { color:var(--accent); background:var(--tint) }
.item:focus-visible { outline:2px solid var(--focus); outline-offset:-2px }
.mark { width:20px; height:20px }
.check { margin-left:auto; width:15px; height:15px; stroke-width:2.4 }
.configure svg { color:var(--muted); width:16px; height:16px }
</style>
