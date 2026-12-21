<script setup lang="ts">
import { computed, onActivated, onDeactivated, onMounted, ref } from 'vue'
import { Globe, KeyRound, Plus, Search, Trash2, X } from 'lucide-vue-next'
import type { LoginChange, LoginSettings } from '../../../shared/types'
import { api, toast } from '@/stores/browser'
import UiSwitch from './ui/UiSwitch.vue'
import PasswordDialog from './PasswordDialog.vue'

type Entry = LoginSettings['accounts'][number]
const settings = ref<LoginSettings>()
const editor = ref<{ entry?: Entry }>()
const query = ref('')
const busy = ref(false)
const failed = ref(false)
const results = computed(() => {
  const term = query.value.trim().toLowerCase()
  return settings.value?.accounts.filter(a => [a.origin, a.name].some(s => s.toLowerCase().includes(term))) ?? []
})

async function refresh(change?: LoginChange) {
  if (busy.value) return
  busy.value = true
  failed.value = false
  try { settings.value = await api.logins(change) }
  catch { failed.value = true }
  finally { busy.value = false }
}

async function remove({ origin, name, auth }: Entry, action: 'remove' | 'forgetPassword') {
  const onlyPassword = action === 'forgetPassword'
  const question = onlyPassword ? '忘记此密码并保留账号？' : '删除此账号及已保存的密码？'
  if (!window.confirm(`${question}\n${origin}\n${name}\n\n此操作无法撤销。`)) return
  await refresh({ action, origin, name, auth: auth && { ...auth } })
  if (!failed.value) toast(onlyPassword ? '已忘记密码，账号已保留' : '账号已删除')
}

function saved(data: LoginSettings) {
  settings.value = data
  query.value = ''
  editor.value = undefined
  toast('密码已保存')
}

onMounted(() => refresh())
onActivated(() => refresh())
onDeactivated(() => {
  editor.value = undefined
  settings.value = undefined
  query.value = ''
})
</script>

<template>
  <div class="passwords">
    <div class="row preference">
      <div>登录时询问是否记住密码
        <small>关闭后不再提示保存账号或更新密码。也可在填写后右键点击密码框，选择「记住密码」。</small>
      </div>
      <UiSwitch :value="settings?.offerSave ?? true" :disabled="busy || !settings" aria-label="登录时询问是否记住密码"
        @update:value="enabled => refresh({ action: 'offerSave', enabled })" />
    </div>
    <div class="row preference">
      <div>点击登录框时自动填充
        <small>只有一个匹配账号时自动填写账号和密码。关闭后可点击登录框或按 ↓ 选择账号。</small>
      </div>
      <UiSwitch :value="settings?.autofill ?? true" :disabled="busy || !settings" aria-label="点击登录框时自动填充"
        @update:value="enabled => refresh({ action: 'autofill', enabled })" />
    </div>
    <div v-if="failed" class="row failure" role="alert">读写失败，请检查系统密钥库和数据目录权限。
      <button class="plain" @click="refresh()">重试</button>
    </div>
    <template v-else-if="settings">
      <div class="row heading">
        <h2>已保存的账号 <small>{{ settings.accounts.length }}</small></h2>
        <span class="spacer" />
        <button class="primary row" :disabled="busy" @click="editor = {}"><Plus />添加密码</button>
      </div>
      <small>账号和密码经系统密钥库加密保存在本机。仅在协议、主机和端口都相同时填充，HTTP 和 HTTPS 分开保存。</small>
      <div v-if="settings.accounts.length" class="row filter">
        <Search />
        <input v-model="query" type="text" placeholder="搜索网站或账号" aria-label="搜索网站或账号" autocomplete="off" spellcheck="false">
        <button v-if="query" class="ico" title="清空搜索" @click="query = ''"><X /></button>
      </div>
      <div v-for="entry in results" :key="JSON.stringify([entry.origin, entry.auth, entry.name])" class="row entry">
        <Globe />
        <div class="identity">
          <div class="clip" :title="entry.origin">{{ entry.origin }}</div>
          <small v-if="entry.auth" class="clip">{{ entry.auth.scheme }} 认证 <bdi>{{ entry.auth.realm }}</bdi></small>
          <small class="clip" :title="entry.name"><bdi>{{ entry.name }}</bdi> · {{ entry.hasPassword ? '已保存密码' : '仅账号' }}</small>
        </div>
        <button class="plain" :disabled="busy" @click="editor = { entry }">
          {{ entry.hasPassword ? '修改密码' : '添加密码' }}
        </button>
        <button v-if="entry.hasPassword" class="plain forget" :disabled="busy" @click="remove(entry, 'forgetPassword')">忘记密码</button>
        <button class="ico remove" :disabled="busy" :aria-label="'删除账号 ' + entry.name" title="删除账号" @click="remove(entry, 'remove')"><Trash2 /></button>
      </div>
      <div v-if="!results.length" class="empty">
        <KeyRound />
        {{ settings.accounts.length ? '没有匹配的网站或账号' : '暂无账号，可手动添加或在登录网站时选择保存' }}
      </div>
      <PasswordDialog v-if="editor" :entry="editor.entry" @close="editor = undefined" @saved="saved" />
    </template>
  </div>
</template>

<style scoped>
.passwords { padding:0 24px 10px }
.preference { gap:20px; justify-content:space-between; padding:20px 0; border-bottom:1px solid var(--line) }
small { display:block; margin-top:4px }
.heading { margin-top:20px; margin-bottom:6px }
.heading small { display:inline; margin-left:4px; font-weight:400 }
.filter { margin:18px 0 8px; padding:0 10px 0 14px; border-radius:12px; background:var(--soft); color:var(--muted) }
.filter:focus-within { box-shadow:0 0 0 2px var(--focus) }
.filter input { flex:1; height:40px; color:var(--ink) }
.entry { padding:14px 0; gap:12px }
.entry + .entry { border-top:1px solid var(--line) }
.entry > svg { color:var(--muted) }
.identity { min-width:0; flex:1; user-select:text }
.entry .forget { color:var(--secondary) }
.entry .forget:hover,
.remove:hover { color:var(--danger) }
@container (max-width:500px) {
  .passwords { padding:0 12px 10px }
  .entry { gap:4px }
  .entry > svg { display:none }
  .entry .plain { padding:8px }
}
@container (max-width:370px) {
  .entry { flex-wrap:wrap }
  .identity { flex-basis:100% }
  .remove { margin-left:auto }
}
</style>
