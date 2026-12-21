<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { ModelConfig } from '../../../shared/types'
import {
  languages, readingModes, translationEngines, type TranslationOptions, type TranslationSettings
} from '../../../shared/translation'
import { act, api, cleanError, manage, model, toast } from '@/stores/browser'
import UiSwitch from './ui/UiSwitch.vue'

const props = defineProps<{ settings: TranslationSettings }>()
const { target, mode, engine, automatic, selection } = props.settings
const draft = ref<TranslationOptions>({ target, mode, engine, automatic, selection })
const services = ref<ModelConfig[]>([])
const loading = ref(true)
const loadError = ref('')
const serviceId = ref(props.settings.serviceId ?? '')
const modelId = ref(props.settings.modelId ?? '')
const service = computed(() => services.value.find(item => item.id === serviceId.value))
const models = computed(() => service.value?.models ?? (service.value ? [service.value.model] : []))
const validModel = computed(() => !!service.value && models.value.includes(modelId.value))

onMounted(async () => {
  try {
    services.value = await api.providers()
    if (!serviceId.value) {
      const initial = services.value.find(item => item.id === model.value?.id) ?? services.value[0]
      serviceId.value = initial?.id ?? ''
      modelId.value = initial?.model ?? ''
    }
  } catch (error) { loadError.value = cleanError(error) }
  finally { loading.value = false }
})

const key = ref('')
const saving = ref(false)
const configured = computed(() => props.settings.configured.includes(draft.value.engine))
watch(() => draft.value.engine, () => { key.value = '' })

async function save(forget = false) {
  if (draft.value.engine === 'model' && !validModel.value) return
  saving.value = true
  const options = { ...draft.value }
  if (forget) options.engine = 'free'
  const saved = await act({
    type: 'translation-settings',
    options: options.engine === 'model' ? { ...options, serviceId: serviceId.value, modelId: modelId.value } : options,
    key: forget || options.engine === 'model' ? undefined : key.value,
    forget: forget ? draft.value.engine : undefined
  })
  saving.value = false
  if (saved) {
    key.value = ''
    draft.value = options
    toast(forget ? '已删除密钥，已切换到免费引擎' : '网页翻译设置已保存')
  }
}
</script>

<template>
  <form @submit.prevent="save()">
    <label class="row setting">目标语言<span class="spacer" />
      <select v-model="draft.target" class="field">
        <option value="system">跟随系统（{{ languages[settings.system] }}）</option>
        <option v-for="(name, code) in languages" :key="code" :value="code">{{ name }}</option>
      </select>
    </label>
    <label class="row setting">默认阅读模式<span class="spacer" />
      <select v-model="draft.mode" class="field">
        <option v-for="(name, id) in readingModes" :key="id" :value="id">{{ name }}</option>
      </select>
    </label>
    <div class="row setting">
      <span>自动翻译外语网页<small>打开外语网页时，自动将页面文字发送给所选翻译服务。付费引擎可能产生费用。</small></span>
      <span class="spacer" /><UiSwitch v-model:value="draft.automatic" aria-label="自动翻译外语网页" />
    </div>
    <div class="row setting">
      <span>划词翻译<small>选中文字后显示翻译按钮。关闭后仍可使用右键菜单。</small></span>
      <span class="spacer" /><UiSwitch v-model:value="draft.selection" aria-label="划词翻译" />
    </div>
    <label class="row setting">翻译引擎<span class="spacer" />
      <select v-model="draft.engine" class="field">
        <option v-for="(name, id) in translationEngines" :key="id" :value="id">{{ name }}</option>
      </select>
    </label>
    <template v-if="draft.engine === 'model' && services.length">
      <label class="row setting">模型服务<span class="spacer" />
        <select v-model="serviceId" class="field" @change="modelId = service?.model ?? ''">
          <option v-if="!service" :value="serviceId" disabled>请重新选择服务</option>
          <option v-for="item in services" :key="item.id" :value="item.id">{{ item.name || item.model }}</option>
        </select>
      </label>
      <label class="row setting">翻译模型<span class="spacer" />
        <select v-model="modelId" class="field" :disabled="!service">
          <option v-if="!validModel" :value="modelId" disabled>请重新选择模型</option>
          <option v-for="id in models" :key="id" :value="id">{{ id }}</option>
        </select>
      </label>
    </template>
    <div class="details stack">
      <small v-if="draft.engine === 'free'">免费引擎使用非官方 Google 翻译接口，无需密钥。服务可能受网络或请求频率限制。</small>
      <div v-else-if="draft.engine === 'model'" class="row">
        <small v-if="loading">正在读取模型服务…</small>
        <small v-else-if="loadError" class="failure">{{ loadError }}</small>
        <small v-else-if="!services.length">还没有模型服务，请先添加。</small>
        <small v-else-if="!validModel" class="failure">原服务或模型已移除，请重新选择。</small>
        <small v-else>复用已保存的服务配置。翻译模型与聊天模型可分别选择。</small>
        <span class="spacer" />
        <button type="button" class="plain" @click="manage('settings', 'model')">管理模型服务</button>
      </div>
      <label v-else>{{ translationEngines[draft.engine] }} API Key
        <input v-model="key" class="field" type="password" autocomplete="off" :required="!configured"
          :placeholder="configured ? '已保存，留空保留当前密钥' : '输入 API Key'" maxlength="4096" />
        <small>密钥由系统加密保存在本机。</small>
      </label>
      <div class="row">
        <button v-if="configured" type="button" class="plain forget" :disabled="saving" @click="save(true)">删除密钥并改用免费引擎</button>
        <span class="spacer" /><button class="primary" :disabled="saving || (draft.engine === 'model' && !validModel)">保存设置</button>
      </div>
    </div>
  </form>
</template>

<style scoped>
.setting { min-height:68px; padding:15px 24px; gap:16px }
.setting + .setting { border-top:1px solid var(--line) }
.setting small { display:block; margin-top:3px }
.setting select { width:min(230px,60%); margin:0 }
.details { padding:0 24px 22px }
.forget { color:var(--danger) }
@container (max-width:500px) {
  .setting { padding:12px; gap:6px }
  .details { padding:0 12px 12px }
}
</style>
