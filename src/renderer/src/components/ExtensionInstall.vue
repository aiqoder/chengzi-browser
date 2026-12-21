<script setup lang="ts">
import { ref } from 'vue'
import { ArrowUpRight, FileArchive, FolderOpen, Store } from 'lucide-vue-next'
import { navigate } from '@/stores/browser'
import { changeExtension, extensionBusy } from '@/stores/extensions'

const value = ref('')
</script>

<template>
  <section class="card install">
    <div class="row">
      <h2>添加扩展</h2><span class="spacer" />
      <button class="row store" @click="navigate('https://chromewebstore.google.com/', true)">
        <Store />浏览 Chrome 应用商店<ArrowUpRight />
      </button>
    </div>
    <form class="row" @submit.prevent="changeExtension({ type: 'store', value })">
      <input v-model.trim="value" class="field" placeholder="粘贴商店详情页链接或扩展 ID" aria-label="商店链接或扩展 ID" maxlength="4096" spellcheck="false">
      <button class="primary" :disabled="!value || extensionBusy">从商店安装</button>
    </form>
    <div class="row sources">
      <button class="row" :disabled="extensionBusy" @click="changeExtension({ type: 'install', source: 'archive' })"><FileArchive />导入 CRX3 或 ZIP</button>
      <button class="row" :disabled="extensionBusy" @click="changeExtension({ type: 'install', source: 'folder' })"><FolderOpen />加载已解压的扩展</button>
    </div>
    <small>仅安装可信扩展。Electron 支持部分 Chrome 接口，依赖原生应用、账号同步或特定网络规则的扩展可能无法正常运行。</small>
  </section>
</template>

<style scoped>
.install { padding:22px 24px; display:grid; gap:16px }
form { gap:12px }
form input { flex:1 }
.sources { gap:10px 24px; flex-wrap:wrap }
.sources button,.store { color:var(--accent); font-size:13px }
.sources button:hover,.store:hover { text-decoration:underline }
.store svg:last-child { width:14px }
</style>
