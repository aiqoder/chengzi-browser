<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { Check, ChevronDown, SlidersHorizontal } from 'lucide-vue-next'
import type { ModelConfig } from '../../../../shared/types'
import { sessionChoices, sessionOptions, thinkingNames } from '../../../../shared/context-window'
import { api, cleanError, manage, model, toast } from '@/stores/browser'
import { brandKind, brandMark } from '../icons/brand/marks'
import GenericMark from '../icons/brand/GenericMark.vue'
import UiPopover from '../ui/UiPopover.vue'
import SettingChoice from './SettingChoice.vue'

defineProps<{ disabled: boolean }>()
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
    // 最大输出按新模型的默认值重置，不把上一个模型的大额度带过去。
    maxOutput.value = defaults.value.maxOutput
    const next = selected.value
    const changes: string[] = []
    if (next.contextWindow !== contextWindow.value) changes.push(`上下文窗口 ${next.contextWindow}`)
    if (next.maxOutput !== maxOutput.value) changes.push(`最大输出 ${next.maxOutput}`)
    if (next.thinking !== thinking.value) {
      const label = levelOptions.value.find(option => option.value === next.thinking)?.label
      changes.push(`思考「${label ?? next.thinking}」`)
    }
    if (changes.length) toast(`已按新模型调整为${changes.join('、')}`)
    open.value = false
  } catch (error) { toast(cleanError(error)) }
  finally { switching.value = false }
}

const caps = computed(() => model.value?.capabilities)
const levelOptions = computed(() => (caps.value?.levels ?? []).map(level => ({
  value: level, label: caps.value?.thinkingToggle && level !== 'off' ? '开启' : thinkingNames[level] ?? level
})))
const defaults = computed(() => sessionOptions(caps.value))
const selected = computed(() => sessionOptions(caps.value, {
  contextWindow: contextWindow.value, maxOutput: maxOutput.value, thinking: thinking.value
}))
watch(selected, next => {
  if (!caps.value) return
  if (next.contextWindow !== contextWindow.value) contextWindow.value = next.contextWindow
  if (next.maxOutput !== maxOutput.value) maxOutput.value = next.maxOutput
  if (next.thinking !== thinking.value) thinking.value = next.thinking
}, { immediate: true })

const sizes = computed(() => caps.value && sessionChoices(caps.value, selected.value))
function sizeOption(value: number, defaultValue: number, unit: number) {
  const label = value % 1_000_000 === 0 ? `${value / 1_000_000}M`
    : value % unit === 0 ? `${value / unit}K` : value.toLocaleString('zh-CN')
  return { value, label: value === defaultValue ? `默认（${label}）` : label }
}
const windowOptions = computed(() => sizes.value?.windows.map(size =>
  sizeOption(size, defaults.value.contextWindow, 1000)) ?? [])
const outputOptions = computed(() => sizes.value?.outputs.map(size =>
  sizeOption(size, Math.min(defaults.value.maxOutput, selected.value.contextWindow), 1024)) ?? [])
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
        <small v-if="!caps?.contextWindow" class="fallback">Pi 未收录此模型，请按服务支持的范围选择。</small>
        <SettingChoice :label="caps?.thinkingToggle ? '思考' : '思考强度'" :model-value="thinking" :options="levelOptions"
          :disabled="levelOptions.length <= 1"
          :title="levelOptions.length <= 1 ? '此模型不支持调整思考强度' : undefined"
          @update:model-value="thinking = String($event)" />
        <SettingChoice label="上下文窗口" :model-value="contextWindow" :options="windowOptions"
          :disabled="windowOptions.length <= 1"
          title="本会话后续请求的总 token 预算，包含输入、工具和输出。历史最多保留最近 6 轮"
          @update:model-value="contextWindow = Number($event)" />
        <SettingChoice label="最大输出" :model-value="maxOutput" :options="outputOptions"
          :disabled="outputOptions.length <= 1"
          title="每次模型调用的输出 token 上限，可能包含思考。实际额度还受上下文剩余空间限制"
          @update:model-value="maxOutput = Number($event)" />
      </div>
      <div class="configure">
        <button class="row item" type="button" @click="open = false; manage('settings', 'model')">
          <SlidersHorizontal />配置模型服务…
        </button>
      </div>
    </div>
  </UiPopover>
</template>

<style scoped>
.trigger { max-width:60%; min-width:0; height:24px; padding:0 5px; gap:4px; border-radius:5px; font-size:12px; color:var(--secondary) }
.trigger:hover,.trigger[aria-expanded=true] { color:var(--ink); background:var(--hover) }
.trigger .mark { width:14px; height:14px; flex:none }
.arrow { width:12px; height:12px; color:var(--muted) }
.picker { width:min(300px,90vw); font-size:13px; line-height:1.4 }
.fallback { display:block; padding:5px 12px }
.models,.settings,.configure { padding:4px }
.models { max-height:224px; overflow:auto; overscroll-behavior:contain }
.settings,.configure { border-top:1px solid var(--line) }
.item { width:100%; height:30px; padding:0 8px; text-align:left; border-radius:5px; gap:8px }
.item:where(:hover:not(:disabled)) { background:var(--hover) }
.item[aria-pressed=true] { color:var(--accent); background:var(--tint) }
.item:focus-visible { outline:2px solid var(--focus); outline-offset:-2px }
.mark { width:20px; height:20px }
.check { margin-left:auto; width:15px; height:15px; stroke-width:2.4 }
.configure svg { color:var(--muted); width:16px; height:16px }
</style>
