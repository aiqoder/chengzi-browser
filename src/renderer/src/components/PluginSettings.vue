<script setup lang="ts">
import { ref } from 'vue'
import type { ExtensionItem } from '../../../shared/extensions'
import { changeExtension, extensionBusy } from '@/stores/extensions'
import { toast } from '@/stores/browser'

const props = defineProps<{ item: ExtensionItem }>()
const emit = defineEmits<{ saved: [] }>()
const draft = ref({ ...props.item.values })

function reset() {
  draft.value = Object.fromEntries(props.item.settings!.map(field => [field.key, field.default]))
}
async function save() {
  const item = props.item
  if (await changeExtension({ type: 'configure', id: item.id, values: { ...draft.value } })) {
    toast(item.hasContent ? '设置已保存，刷新网页后生效' : '插件设置已保存')
    emit('saved')
  }
}
</script>

<template>
  <form @submit.prevent="save">
    <label v-for="field in item.settings" :key="field.key" :class="{ check: field.type === 'checkbox' }">
      {{ field.label }}
      <input v-if="field.type === 'checkbox'" v-model="draft[field.key]" type="checkbox">
      <select v-else-if="field.type === 'select'" v-model="draft[field.key]">
        <option v-for="choice in field.options" :key="choice" :value="choice">{{ choice }}</option>
      </select>
      <input v-else-if="field.type === 'number'" v-model.number="draft[field.key]" type="number" step="any" required>
      <input v-else v-model="draft[field.key]" type="text" maxlength="2048">
    </label>
    <small v-if="item.hasContent">配置会传给网页脚本，请勿填写密码或密钥。</small>
    <div class="row">
      <button type="button" class="plain" @click="reset">恢复默认</button>
      <span class="spacer" />
      <button type="submit" class="primary" :disabled="extensionBusy">保存设置</button>
    </div>
  </form>
</template>

<style scoped>
form { display:grid; gap:16px; padding:12px; max-width:440px; font-size:13px }
label { display:flex; flex-direction:column; gap:6px; overflow-wrap:anywhere; min-width:0 }
.check { flex-direction:row; justify-content:space-between; align-items:center }
input[type=checkbox] { width:17px; height:17px; accent-color:var(--solid); flex:none }
select,input:not([type=checkbox]) { color:inherit; font:inherit; background:var(--soft); border:1px solid var(--line); border-radius:8px; padding:8px; width:100% }
input:focus-visible { outline:2px solid var(--focus) }
button { padding:8px 12px }
</style>
