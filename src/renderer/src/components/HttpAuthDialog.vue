<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { HttpAuthCredentials, HttpAuthPrompt } from '../../../shared/types'
import { act } from '@/stores/browser'

const props = defineProps<{ prompt: HttpAuthPrompt }>()
const modal = ref<HTMLDialogElement>()
const saved = props.prompt.saved ?? []
const selected = ref(props.prompt.autofill && !props.prompt.retry && saved.length === 1 ? saved[0].name : '')
const useSaved = computed(() => saved.some(a => a.name === selected.value && a.hasPassword))
const username = ref('')
const password = ref<HTMLInputElement>()
const remember = ref(false)
onMounted(() => modal.value?.showModal())

function respond(login: boolean) {
  let credentials: HttpAuthCredentials | undefined
  if (login) {
    credentials = useSaved.value
      ? { username: selected.value, useSaved: true }
      : { username: selected.value || username.value, password: password.value!.value, remember: remember.value }
  }
  if (password.value) password.value.value = ''
  void act({ type: 'http-auth', requestId: props.prompt.requestId, credentials })
}
</script>

<template>
  <dialog ref="modal" aria-labelledby="auth-title" @cancel.prevent="respond(false)">
    <form class="stack" autocomplete="off" @submit.prevent="respond(true)">
      <div>
        <h2 id="auth-title">登录网站</h2>
        <div class="origin">{{ prompt.origin }}</div>
        <small>{{ prompt.scheme }} 认证<span v-if="prompt.realm"> · <bdi>{{ prompt.realm }}</bdi></span><span v-if="prompt.origin.startsWith('http:')"> · 连接未加密，请确认网站可信</span></small>
      </div>
      <div v-if="prompt.retry" class="failure" role="alert">登录失败，请检查用户名和密码后重试。</div>
      <label v-if="saved.length">已保存的账号
        <select v-model="selected" class="field" @change="remember = false">
          <option value="">手动输入账号和密码</option>
          <option v-for="account in saved" :key="account.name" :value="account.name">
            {{ account.name }} · {{ account.hasPassword ? '使用已保存的密码' : '仅账号' }}
          </option>
        </select>
      </label>
      <label v-if="!selected">用户名<input v-model="username" class="field" required autofocus spellcheck="false"
        :placeholder="prompt.scheme === 'NTLM' ? '域名\\用户名 或 用户名' : ''"></label>
      <label v-if="!useSaved" :key="selected">密码<input ref="password" class="field" type="password" :autofocus="!!selected"></label>
      <label v-if="!useSaved && prompt.offerSave" class="row">
        <input v-model="remember" type="checkbox">登录成功后在本机记住密码
      </label>
      <div class="row">
        <span class="spacer" />
        <button class="plain" type="button" @click="respond(false)">取消</button>
        <button class="primary" type="submit" :autofocus="useSaved">登录</button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
dialog { border: 1px solid var(--line); border-radius: 16px; color: var(--ink); background: var(--paper);
  box-shadow: var(--shadow); width: 420px; padding: 24px; line-height: 1.6 }
dialog::backdrop { background: var(--ec-overlay) }
h2 { margin: 0 0 6px; font-size: 16px; font-weight: 550 }
.origin { overflow-wrap: anywhere; user-select: text; font-size: 14px }
small { overflow-wrap: anywhere }
</style>
