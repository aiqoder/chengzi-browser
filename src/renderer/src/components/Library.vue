<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Copy, Pencil, Trash2, X } from 'lucide-vue-next'
import { address, copy, copyTab, currentProfile, dialog, notes, notice, profile, toast } from '@/stores/browser'
import { defaults, editIndex, links } from '@/stores/links'
import ProfilesPanel from './ProfilesPanel.vue'

const modal = ref<HTMLDialogElement>()
const labels = { '': '', notes: '阅读笔记', profiles: '账号空间', links: '快捷网站' }
const name = ref('')
const url = ref('')
const mine = computed(() => notes.value.filter(n => n.profile === profile.value))
const time = (ms: number) => new Date(ms).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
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
        <h2>{{ dialog === 'profiles' && copyTab ? '在另一空间打开' : labels[dialog] }}</h2><span class="spacer" />
        <button class="ico" title="关闭" @click="dialog = ''"><X /></button>
      </div>
      <ProfilesPanel v-if="dialog === 'profiles'" />
      <template v-else-if="dialog === 'notes'">
        <p v-if="currentProfile?.private" class="muted">隐私空间中的笔记会在关闭窗口后清除。</p>
        <p v-if="!mine.length" class="empty">点击助手回答下的笔记图标，即可保存到这里。</p>
        <div v-for="note in mine" :key="note.time" class="note">
          <div class="row">
            <small>{{ time(note.time) }}</small><span class="spacer" />
            <button class="ico" title="复制" @click="copy(note.text)"><Copy /></button>
            <button class="ico" title="删除" @click="notes.splice(notes.indexOf(note), 1)"><Trash2 /></button>
          </div>
          <textarea v-model="note.text" aria-label="编辑笔记" class="field" rows="5" />
        </div>
      </template>
      <template v-else-if="dialog === 'links'">
        <p v-if="currentProfile?.private" class="muted">快捷网站由所有空间共用。请在普通空间中编辑，以免保存隐私网址。</p>
        <template v-else-if="editIndex === -2">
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
      </template>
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
.empty { color:var(--muted); padding:20px 0; text-align:center }
.note,.create { margin-top:16px }
.note textarea { margin-top:4px; resize:vertical; line-height:1.6 }
.toast { max-width:60vw; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.muted { line-height:1.7 }
</style>
