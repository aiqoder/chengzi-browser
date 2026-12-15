<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import {
  CONTEXT_PRESETS, DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_OUTPUT, MIN_CONTEXT_WINDOW, OUTPUT_PRESETS
} from '../../../shared/context-window'
import type { ModelConfig } from '../../../shared/types'
import { api, cleanError, model, toast } from '@/stores/browser'
import { useThemeStore } from '@/stores/themeStore'
import { themes } from '@/theme/github'
import PlusIcon from './icons/PlusIcon.vue'
import TrashIcon from './icons/TrashIcon.vue'
import GenericMark from './icons/brand/GenericMark.vue'
import { brandKind, brandMark } from './icons/brand/marks'
import UiButton from './ui/UiButton.vue'
import UiField from './ui/UiField.vue'
import UiPresetField from './ui/UiPresetField.vue'
import UiSwitch from './ui/UiSwitch.vue'
import ServiceModelSelect from './ServiceModelSelect.vue'

const theme = useThemeStore()
const palette = computed(() => ({ ...themes[theme.isDark ? 'github-dark' : 'github-light'].cssVars }))
const protocols = {
  openai: { label: 'OpenAI 兼容', endpoint: 'https://api.openai.com/v1' },
  anthropic: { label: 'Anthropic Messages', endpoint: 'https://api.anthropic.com/v1' },
  gateway: { label: 'Vercel AI Gateway', endpoint: '' }
}
const blank: ModelConfig = { provider: 'openai', endpoint: protocols.openai.endpoint, model: '', hasKey: false }
const services = ref<ModelConfig[]>([])
function draft(config: ModelConfig) {
  return { ...config, models: config.models ? [...config.models] : config.model ? [config.model] : [] }
}
const form = ref(draft(model.value ?? blank))
const key = ref('')
const forget = ref(false)
const confirming = ref(false)
const error = ref('')
const status = ref('')
const probeError = ref('')
const pending = ref('load')
const installed = ref<string[]>()
const loadingModels = ref(false)
let probeVersion = 0
const saved = computed(() => services.value.find(item => item.id === form.value.id))
const same = computed(() => saved.value?.provider === form.value.provider &&
  saved.value.endpoint === form.value.endpoint.trim().replace(/\/+$/, '').replace(/\/models$/i, ''))
const keepKey = computed(() => same.value && saved.value?.hasKey && !forget.value)
const submittedKey = computed(() => key.value.trim() || (forget.value ? '' : undefined))
const rows = computed(() => services.value.map(config => ({
  config,
  name: config.name || config.model,
  mark: brandMark(brandKind(config.name || config.model))
})))
const sizeLabel = (value: number) => value >= 1_000_000 ? `${value / 1_000_000}M` : `${value / 1000}K`
/** 当前模型在 pi 目录里的声明；查不到时档位展示完整预设。 */
const catalog = ref<{ contextWindow: number | null; maxOutput: number | null } | null>(null)
const contextPresets = computed(() => {
  const cap = catalog.value?.contextWindow
  const values = CONTEXT_PRESETS.filter(value => !cap || value <= cap)
  if (cap && cap >= MIN_CONTEXT_WINDOW && !values.includes(cap)) values.push(cap)
  return [...values].sort((a, b) => a - b).map(value => ({ value, label: sizeLabel(value) }))
})
const outputPresets = computed(() => {
  const cap = catalog.value?.maxOutput
  const values = OUTPUT_PRESETS.filter(value => !cap || value <= cap)
  if (cap && cap >= 256 && !values.includes(cap)) values.push(cap)
  return [...values].sort((a, b) => a - b).map(value => ({ value, label: `${value / 1024}K` }))
})
const contextPlaceholder = computed(() => {
  const fromPi = catalog.value?.contextWindow
  if (fromPi) return `目录 ${sizeLabel(fromPi)}，最低 ${MIN_CONTEXT_WINDOW / 1000}K`
  return `默认 ${DEFAULT_CONTEXT_WINDOW / 1000}K，最低 ${MIN_CONTEXT_WINDOW / 1000}K`
})
const outputPlaceholder = computed(() => {
  const fromPi = catalog.value?.maxOutput
  if (fromPi) return `目录 ${fromPi / 1024}K`
  return `默认 ${DEFAULT_MAX_OUTPUT / 1024}K`
})

watch(() => form.value.model, async (id, _, onCleanup) => {
  if (!id.trim()) { catalog.value = null; return }
  let stale = false
  onCleanup(() => { stale = true })
  try {
    const info = await api.catalog(id)
    if (!stale) catalog.value = info
  } catch { if (!stale) catalog.value = null }
}, { immediate: true })

onMounted(async () => {
  try { services.value = await api.providers() }
  catch (e) { error.value = cleanError(e) }
  finally { pending.value = '' }
})

function resetResult() {
  probeVersion++
  loadingModels.value = false
  installed.value = undefined
  error.value = ''
  probeError.value = ''
  status.value = ''
  confirming.value = false
}
function edit(config: ModelConfig) {
  form.value = draft(config)
  key.value = ''
  forget.value = false
  resetResult()
}
function changeProtocol(provider: keyof typeof protocols) {
  if (provider === form.value.provider) return
  edit({ ...form.value, provider, endpoint: protocols[provider].endpoint, model: '', models: [], hasKey: false })
}
function changeEndpoint(endpoint: string) {
  form.value.endpoint = endpoint
  key.value = ''
  forget.value = false
  resetResult()
}

async function probe() {
  if (loadingModels.value) return
  const version = ++probeVersion
  loadingModels.value = true
  probeError.value = status.value = ''
  try {
    const { models, ms } = await api.probe({ ...form.value, models: undefined }, submittedKey.value)
    // 请求期间用户仍可编辑连接信息或切换服务。
    if (version !== probeVersion) return
    installed.value = models
    status.value = `连接成功 · ${ms} ms · ${models.length ? `${models.length} 个模型` : '列表为空，可手填模型 ID'}`
  } catch (e) {
    if (version !== probeVersion) return
    installed.value = []
    probeError.value = cleanError(e)
  } finally {
    if (version === probeVersion) loadingModels.value = false
  }
}

async function detectOllama() {
  resetResult()
  pending.value = 'ollama'
  try {
    const models = await api.ollamaModels()
    if (!models.length) {
      error.value = '已连接 Ollama，尚无可用模型。请先在 Ollama 中下载聊天模型。'
      return
    }
    const endpoint = 'http://127.0.0.1:11434/v1'
    const existing = services.value.find(item => item.provider === 'openai' && item.endpoint === endpoint && !item.hasKey)
    edit(existing || { name: 'Ollama', provider: 'openai', endpoint, model: models[0], hasKey: false })
    installed.value = models
    status.value = `检测到 ${models.length} 个本机模型`
  } catch {
    error.value = '未连接到本机 Ollama，请确认它已在 11434 端口启动。'
  } finally { pending.value = '' }
}

async function remove() {
  const id = saved.value?.id
  if (!id || !confirming.value) return
  pending.value = 'remove'
  try {
    model.value = await api.removeProvider(id)
    services.value = services.value.filter(item => item.id !== id)
    edit(model.value ?? blank)
    toast('已删除模型服务')
  } catch (e) { error.value = cleanError(e) }
  finally { pending.value = '' }
}

async function save() {
  if (pending.value || confirming.value || !form.value.models.length) return
  pending.value = 'save'
  try {
    model.value = await api.save({ ...form.value, models: [...form.value.models] }, submittedKey.value)
    edit(model.value)
    services.value = await api.providers()
    toast('设置已保存')
  } catch (e) { error.value = cleanError(e) }
  finally { pending.value = '' }
}
</script>

<template>
  <form class="model-settings" :style="palette" @submit.prevent="save">
    <fieldset :disabled="!!pending" class="panels">
      <aside aria-label="模型服务">
        <ul class="services">
          <li v-for="row in rows" :key="row.config.id">
            <button type="button" class="service" :aria-pressed="row.config.id === form.id"
              @click="edit(row.config)">
              <component :is="row.mark" v-if="row.mark" width="18" height="18" />
              <GenericMark v-else :name="row.name" width="18" height="18" />
              <span class="service-copy">
                <strong class="clip">{{ row.name }}</strong>
                <small class="clip">{{ protocols[row.config.provider].label }} · {{ row.config.models?.length ?? 1 }} 个模型</small>
              </span>
              <small v-if="row.config.id === model?.id" class="success">使用中</small>
            </button>
          </li>
          <li>
            <button type="button" class="add" :aria-pressed="!form.id" @click="edit(blank)">
              <span class="plus"><PlusIcon width="13" /></span>添加模型服务
            </button>
          </li>
        </ul>
        <UiButton size="small" :loading="pending === 'ollama'" @click="detectOllama">检测本机 Ollama 模型</UiButton>
      </aside>

      <section>
        <p v-if="error" class="danger" role="alert">{{ error }}</p>
        <p v-else-if="pending === 'save'" class="hint">保存中…</p>

        <div class="group">
          <div class="group">
            <label>服务名称
              <UiField v-model="form.name" :maxlength="80" placeholder="留空使用服务地址" />
            </label>
            <div class="format">
              <span>API 格式</span>
              <div class="segmented" role="group" aria-label="API 格式">
                <UiButton v-for="(option, id) in protocols" :key="id" size="small"
                  :aria-pressed="id === form.provider" @click="changeProtocol(id)">{{ option.label }}</UiButton>
              </div>
            </div>
            <label v-if="form.provider !== 'gateway'">接口地址（Base URL）
              <UiField :model-value="form.endpoint" required type="url" spellcheck="false"
                placeholder="https://…/v1" @update:model-value="changeEndpoint" />
            </label>
            <label>API Key
              <UiField v-model="key" type="password" autocomplete="off" spellcheck="false"
                :placeholder="keepKey ? '已加密保存，留空不变' : form.provider === 'openai' ? '无密钥的本地服务可留空' : '请输入密钥'"
                @update:model-value="resetResult" />
            </label>
            <small v-if="saved?.hasKey && !same" class="warning">协议或地址已更改，保存后将移除原密钥。</small>
            <div v-if="same && saved?.hasKey && !key && form.provider === 'openai'" class="row forget">
              <UiSwitch v-model:value="forget" size="small" aria-label="删除已保存的密钥" @update:value="resetResult" />
              删除已保存的密钥
            </div>
          </div>

          <div class="row">
            <small>模型（可多选）</small>
            <span class="spacer" />
            <small v-if="status" class="success clip" role="status" :title="status">{{ status }}</small>
            <UiButton size="small" :loading="loadingModels" @click="probe">测试连接</UiButton>
          </div>
          <ServiceModelSelect v-model="form.models" v-model:current="form.model" :options="installed"
            :loading="loadingModels" @open="!installed && probe()" />
          <small v-if="probeError" class="danger" role="alert">{{ probeError }}</small>

          <div class="group">
            <div class="field-group">
              <small>上下文窗口（tokens）</small>
              <UiPresetField :model-value="form.contextWindow" :presets="contextPresets"
                :min="MIN_CONTEXT_WINDOW" :max="2_000_000" aria-label="上下文窗口"
                :placeholder="contextPlaceholder"
                @update:model-value="form.contextWindow = $event ? Number($event) : undefined" />
            </div>
            <div class="field-group">
              <small>最大输出（tokens）</small>
              <UiPresetField :model-value="form.maxOutput" :presets="outputPresets"
                :min="256" :max="1_000_000" aria-label="最大输出"
                :placeholder="outputPlaceholder"
                @update:model-value="form.maxOutput = $event ? Number($event) : undefined" />
            </div>
            <div v-if="form.provider !== 'gateway'" class="format">
              <span>推理能力</span>
              <div class="segmented" role="group" aria-label="推理能力">
                <UiButton size="small" :aria-pressed="form.reasoning === undefined"
                  @click="form.reasoning = undefined">自动</UiButton>
                <UiButton size="small" :aria-pressed="form.reasoning === true"
                  @click="form.reasoning = true">支持</UiButton>
                <UiButton size="small" :aria-pressed="form.reasoning === false"
                  @click="form.reasoning = false">不支持</UiButton>
              </div>
            </div>
            <div v-if="form.provider !== 'gateway'" class="format">
              <span>图片输入</span>
              <div class="segmented" role="group" aria-label="图片输入能力">
                <UiButton size="small" :aria-pressed="form.vision === undefined"
                  @click="form.vision = undefined">自动</UiButton>
                <UiButton size="small" :aria-pressed="form.vision === true"
                  @click="form.vision = true">支持</UiButton>
                <UiButton size="small" :aria-pressed="form.vision === false"
                  @click="form.vision = false">不支持</UiButton>
              </div>
            </div>
          </div>

          <small class="hint">密钥由系统密钥库加密。所选服务会收到问题、对话上下文和工具按需查询的当前网页内容。</small>
        </div>

        <div class="actions">
          <template v-if="confirming">
            <span class="danger">删除此服务和密钥？</span>
            <span class="spacer" />
            <UiButton size="small" @click="confirming = false">取消</UiButton>
            <UiButton size="small" class="danger" :loading="pending === 'remove'" @click="remove">确认删除</UiButton>
          </template>
          <template v-else>
            <UiButton v-if="saved" size="small" class="danger" @click="confirming = true">
              <TrashIcon width="15" />删除服务
            </UiButton>
            <span class="spacer" />
            <UiButton attr-type="submit" type="primary" :loading="pending === 'save'"
              :disabled="!form.models.length">保存并使用</UiButton>
          </template>
        </div>
      </section>
    </fieldset>
  </form>
</template>

<style scoped>
.model-settings {
  --ec-field:var(--ec-canvas-inset); --ec-field-border:color-mix(in srgb,var(--ec-fg) 20%,transparent);
  --ec-text-body:13px; --ec-text-meta:12px; --ec-on-accent:var(--ec-canvas);
  --text:var(--ec-fg); --text-muted:var(--ec-fg-muted); --text-dim:var(--ec-fg-muted);
  --accent:var(--ec-accent); --accent-hover:color-mix(in srgb,var(--ec-accent) 90%,var(--ec-fg));
  --surface-hover:var(--ec-canvas-inset); --border:var(--ec-border); --border-strong:var(--ec-field-border);
  --radius-sm:8px; color:var(--ec-fg); font-size:var(--ec-text-body); line-height:1.5
}
.panels { display:grid; grid-template-columns:272px minmax(0,1fr); gap:0; margin:0; padding:0; border:0; min-width:0 }
aside,section { display:flex; flex-direction:column; min-width:0 }
aside { gap:10px; padding-right:16px; border-right:1px solid var(--ec-border) }
section { gap:12px; padding-left:24px }

.services { display:flex; flex-direction:column; gap:6px; flex:1; min-height:0; margin:0; padding:0; overflow:auto; list-style:none }
.service { display:flex; align-items:center; gap:9px; width:100%; min-width:0; padding:8px 10px; border:1px solid var(--ec-border);
  border-radius:12px; background:transparent; color:inherit; font:inherit; text-align:left; cursor:pointer }
.service:hover { background:var(--ec-canvas-inset); border-color:var(--ec-field-border) }
.service[aria-pressed=true],.add[aria-pressed=true] { border-color:transparent; background:color-mix(in srgb,var(--ec-accent) 14%,transparent) }
.service-copy { display:flex; flex-direction:column; flex:1; min-width:0; gap:1px }
.service-copy strong { font-size:var(--ec-text-body); font-weight:500 }
.service-copy small { color:var(--ec-fg-muted); font-size:var(--ec-text-meta) }
.add { display:flex; align-items:center; gap:8px; width:100%; padding:8px 10px; border:1px dashed var(--ec-field-border);
  border-radius:12px; background:transparent; color:var(--ec-fg); font:inherit; font-size:var(--ec-text-body);
  font-weight:500; cursor:pointer }
.add:hover { background:var(--ec-canvas-inset) }
.plus { display:grid; place-items:center; width:18px; height:18px; border-radius:6px;
  background:var(--ec-canvas-inset); color:var(--ec-fg-muted) }

.group { display:flex; flex-direction:column; gap:10px; min-width:0 }
label { display:flex; flex-direction:column; gap:6px; min-width:0; font-size:var(--ec-text-meta); color:var(--ec-fg-muted) }
.format { display:flex; align-items:center; gap:12px; flex-wrap:wrap; font-size:var(--ec-text-meta); color:var(--ec-fg-muted) }
.segmented { display:flex; flex-wrap:wrap; gap:2px; padding:3px; border-radius:16px; background:var(--ec-canvas-inset) }
.segmented .ui-btn { border-color:transparent; background:transparent; border-radius:999px; min-height:26px; padding:0 12px }
.segmented .ui-btn[aria-pressed=true] { background:var(--ec-canvas); color:var(--ec-accent); box-shadow:0 1px 3px #0002 }
.row { display:flex; align-items:center; gap:8px; min-width:0 }
.forget { font-size:var(--ec-text-meta); color:var(--ec-fg-muted) }
.row > :not(.clip,.spacer) { flex-shrink:0 }
.field-group { display:flex; flex-direction:column; gap:7px; min-width:0; font-size:var(--ec-text-meta); color:var(--ec-fg-muted) }
.field-group small { font-size:var(--ec-text-meta); color:var(--ec-fg-muted) }
.hint { margin:0; color:var(--ec-fg-muted); font-size:var(--ec-text-meta) }
.success { color:var(--ec-success) }
.danger { color:var(--ec-danger); overflow-wrap:anywhere }
.warning { color:var(--ec-attention) }
.actions { display:flex; align-items:center; gap:8px; margin-top:auto; padding-top:14px; border-top:1px solid var(--ec-border) }
.spacer { flex:1 }
@container (max-width:680px) {
  .panels { grid-template-columns:minmax(0,1fr) }
  aside { padding:0 0 12px; border-right:0; border-bottom:1px solid var(--ec-border) }
  .services { flex:auto; max-height:200px }
  section { padding:12px 0 0 }
}
</style>
