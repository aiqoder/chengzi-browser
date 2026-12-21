<script setup lang="ts">
import { onMounted, ref } from 'vue'
import type { HttpAuthPrompt } from '../../../shared/types'
import { act } from '@/stores/browser'

const props = defineProps<{ prompt: HttpAuthPrompt }>()
const modal = ref<HTMLDialogElement>()
const username = ref<HTMLInputElement>()
const password = ref<HTMLInputElement>()
onMounted(() => modal.value?.showModal())

function respond(login: boolean) {
  const credentials = login ? { username: username.value!.value, password: password.value!.value } : undefined
  password.value!.value = ''
  void act({ type: 'http-auth', requestId: props.prompt.requestId, credentials })
}
</script>

<template>
  <dialog ref="modal" aria-labelledby="auth-title" @cancel.prevent="respond(false)">
    <form class="stack" autocomplete="off" @submit.prevent="respond(true)">
      <div>
        <h2 id="auth-title">登录网站</h2>
        <div class="origin">{{ prompt.origin }}</div>
        <small>{{ prompt.scheme }} 认证<span v-if="prompt.origin.startsWith('http:')"> · 连接未加密，请确认网站可信</span></small>
      </div>
      <div v-if="prompt.retry" class="failure" role="alert">登录失败，请检查用户名和密码后重试。</div>
      <label>用户名<input ref="username" class="field" required autofocus spellcheck="false"
        :placeholder="prompt.scheme === 'NTLM' ? '域名\\用户名 或 用户名' : ''"></label>
      <label>密码<input ref="password" class="field" type="password"></label>
      <div class="row">
        <span class="spacer" />
        <button class="plain" type="button" @click="respond(false)">取消</button>
        <button class="primary" type="submit">登录</button>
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
</style>
