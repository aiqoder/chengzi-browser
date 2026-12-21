<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { Pencil, X } from 'lucide-vue-next'
import { address, dialog, notice, toast } from '@/stores/browser'
import { defaults, editIndex, links } from '@/stores/links'

const modal = ref<HTMLDialogElement>()
const name = ref('')
const url = ref('')
onMounted(() => modal.value?.showModal())
watch(editIndex, i => {
  name.value = links.value[i]?.title || ''
  url.value = links.value[i]?.url || ''
}, { immediate: true })
function saveLink() {
  const href = address(url.value, false)
  if (!href) return toast('请填写有效的网址')
  if (links.value.some((link, i) => link.url === href && editIndex.value !== i)) return toast('该网址已添加')
  const link = { title: name.value.trim() || new URL(href).hostname, url: href }
  if (editIndex.value < 0) links.value.push(link)
  else links.value[editIndex.value] = link
  dialog.value = ''
}
</script>

<template>
  <dialog ref="modal" @click.self="dialog = ''" @cancel.prevent="dialog = ''">
    <div class="body">
      <div class="row title">
        <h2>快捷网站</h2><span class="spacer" />
        <button class="ico" title="关闭" @click="dialog = ''"><X /></button>
      </div>
      <template v-if="editIndex === -2">
        <button v-for="(link, i) in links" :key="link.url" class="row item" @click="editIndex = i">
          <span class="clip">{{ link.title }}</span><span class="spacer" /><small class="clip">{{ link.url }}</small><Pencil />
        </button>
        <div class="row create">
          <button class="plain" @click="links = defaults.map(link => ({ ...link }))">恢复默认</button><span class="spacer" />
          <button v-if="links.length < 8" class="primary" @click="editIndex = -1">添加网站</button>
        </div>
      </template>
      <form v-else class="stack" @submit.prevent="saveLink">
        <label>网站名称<input v-model="name" class="field" maxlength="30" placeholder="例如：维基百科"></label>
        <label>网址<input v-model="url" class="field" required placeholder="https://www.wikipedia.org"></label>
        <div class="row">
          <button v-if="editIndex >= 0" class="plain" type="button" @click="links.splice(editIndex, 1); dialog = ''">移除</button>
          <span class="spacer" /><button class="primary">保存</button>
        </div>
      </form>
    </div>
    <div v-if="notice" class="toast">{{ notice }}</div>
  </dialog>
</template>

<style scoped>
dialog { border:1px solid var(--edge); color:var(--ink); padding:0; background:var(--paper); width:min(500px,90vw); max-height:86vh; border-radius:21px; box-shadow:var(--shadow) }
dialog::backdrop { background:var(--ec-overlay); backdrop-filter:blur(6px) }
.body { padding:21px 24px 24px }
.title { margin-bottom:20px }
h2 { margin:0; font-size:18px; font-weight:650 }
.item { padding:11px 8px; border-radius:10px; gap:12px; color:var(--secondary); width:100% }
.item:hover { background:var(--soft) }
.item small { white-space:nowrap; display:block; max-width:60% }
.create { margin-top:16px }
.toast { max-width:60vw; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
</style>
