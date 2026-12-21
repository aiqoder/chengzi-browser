<script setup lang="ts">
import { computed, ref } from 'vue'
import type { LoginSettings } from '../../../shared/types'
import { api, cleanError } from '@/stores/browser'
import UiDialog from './ui/UiDialog.vue'

const props = defineProps<{ entry?: LoginSettings['accounts'][number] }>()
const emit = defineEmits<{ close: []; saved: [data: LoginSettings] }>()
const site = ref(props.entry?.origin ?? '')
const name = ref(props.entry?.name ?? '')
const password = ref('')
const error = ref('')
const busy = ref(false)
const origin = computed(() => {
  const text = site.value.trim()
  const url = URL.parse(text.includes('://') ? text : 'https://' + text)
  if (url && /^https?:$/.test(url.protocol) && !url.username && !url.password) return url.origin
})

async function save() {
  if (busy.value) return
  if (!origin.value) {
    error.value = '请输入有效的 HTTP 或 HTTPS 网站地址，网址中不能包含账号或密码'
    return
  }
  busy.value = true
  try {
    const data = await api.logins({
      action: props.entry ? 'update' : 'add', origin: origin.value, auth: props.entry?.auth && { ...props.entry.auth },
      name: name.value.trim(), password: password.value
    })
    emit('saved', data)
  } catch (e) { error.value = cleanError(e) }
  finally { busy.value = false }
}
</script>

<template>
  <UiDialog show :title="entry?.hasPassword ? '修改密码' : '添加密码'" width="420px" @update:show="emit('close')">
    <form class="stack" autocomplete="off" method="post" @submit.prevent="save">
      <label>网站
        <input v-model="site" :autofocus="!entry" :readonly="!!entry" class="field" required maxlength="2048"
          placeholder="https://example.com" spellcheck="false">
        <small v-if="!entry">{{ origin ? '仅用于 ' + origin : '默认使用 HTTPS。添加 HTTP 网站时请写明 http://' }}</small>
        <small v-if="entry?.auth">{{ entry.auth.scheme }} 认证 <bdi>{{ entry.auth.realm }}</bdi></small>
        <small v-if="origin?.startsWith('http:')" class="failure">HTTP 连接未加密，登录时密码可能被截获。</small>
      </label>
      <label>账号
        <input v-model="name" :readonly="!!entry" class="field" required maxlength="254" placeholder="用户名、邮箱或手机号" spellcheck="false">
      </label>
      <label>{{ entry?.hasPassword ? '新密码' : '密码' }}
        <input v-model="password" :autofocus="!!entry" type="password" class="field" required maxlength="4096" autocomplete="new-password">
        <small v-if="entry">只更新浏览器保存的密码，不会修改网站上的密码。</small>
      </label>
      <div v-if="error" class="failure" role="alert">{{ error }}</div>
      <div class="row">
        <span class="spacer" />
        <button type="button" class="plain" @click="emit('close')">取消</button>
        <button class="primary" :disabled="busy || !name.trim() || !password">保存</button>
      </div>
    </form>
  </UiDialog>
</template>
