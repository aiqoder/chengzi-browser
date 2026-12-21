<script setup lang="ts">
import { computed } from 'vue'
import { Pin, PinOff, Puzzle, RefreshCw, Trash2 } from 'lucide-vue-next'
import { extensions, changeExtension, extensionBusy } from '@/stores/extensions'
import ExtensionInstall from './ExtensionInstall.vue'

const props = defineProps<{ query: string }>()
const sources = { store: 'Chrome 应用商店', folder: '本地目录', zip: 'ZIP', crx: 'CRX3' }
const filtered = computed(() => extensions.value.filter(item =>
  [item.name, item.description, item.id, ...item.permissions].join(' ').toLowerCase().includes(props.query.trim().toLowerCase())))
</script>

<template>
  <div class="scroll-area">
    <div class="column">
      <ExtensionInstall />
      <div class="row bar">
        <h2>{{ query ? '搜索结果' : '已安装' }}</h2><small>{{ filtered.length }}</small>
        <span class="spacer" /><small v-if="extensionBusy" role="status">正在处理扩展…</small>
      </div>
      <div v-if="!filtered.length" class="empty"><Puzzle />{{ query ? '没有匹配的扩展' : '尚未添加扩展' }}</div>
      <div v-else class="card">
        <article v-for="item in filtered" :key="item.id">
          <div class="row summary">
            <img v-if="item.icon" :src="item.icon" width="38" height="38" alt=""><Puzzle v-else class="placeholder" />
            <div class="spacer">
              <h2 class="clip" :title="item.name">{{ item.name }}</h2>
              <small>{{ sources[item.source] }} · {{ item.version }} · MV{{ item.manifestVersion }}</small>
            </div>
            <button v-if="item.action" class="ico" :class="{ fixed: item.pinned }" :title="item.pinned ? '取消固定' : '固定到工具栏'"
              :disabled="extensionBusy" @click="changeExtension({ type: 'pin', id: item.id })">
              <PinOff v-if="item.pinned" /><Pin v-else />
            </button>
            <button role="switch" :aria-label="'启用 ' + item.name" :aria-checked="item.enabled" :disabled="extensionBusy"
              @click="changeExtension({ type: 'toggle', id: item.id })"><span /></button>
          </div>
          <p v-if="item.description">{{ item.description }}</p>
          <p v-if="item.error" class="failure" role="alert">{{ item.error }}</p>
          <p v-if="item.warnings.length" class="warning">{{ item.warnings.join(' · ') }}</p>
          <details>
            <summary>权限和扩展 ID</summary>
            <div>{{ item.permissions.join('、') || '未声明权限' }}</div>
            <code>{{ item.id }}</code>
          </details>
          <div class="row actions">
            <button v-if="item.options" class="plain" :disabled="extensionBusy || !item.enabled"
              @click="changeExtension({ type: 'options', id: item.id })">扩展选项</button>
            <button class="row plain" :disabled="extensionBusy"
              @click="changeExtension({ type: 'update', id: item.id })">
              <RefreshCw />{{ item.source === 'store' ? '检查更新' : '从原位置更新' }}
            </button>
            <button class="plain" :disabled="extensionBusy || !item.enabled"
              @click="changeExtension({ type: 'reload', id: item.id })">重新加载</button>
            <span class="spacer" />
            <button class="ico" title="移除扩展" :disabled="extensionBusy"
              @click="changeExtension({ type: 'remove', id: item.id })"><Trash2 /></button>
          </div>
        </article>
      </div>
    </div>
  </div>
</template>

<style scoped>
.bar { margin-top:24px }
article { padding:20px 24px 14px; overflow-wrap:anywhere }
article + article { border-top:1px solid var(--line) }
.summary { gap:14px }
.summary .spacer { min-width:0 }
.placeholder { width:38px; height:38px; color:var(--muted); padding:5px }
.fixed,.warning { color:var(--accent) }
[role=switch] { width:36px; height:21px; border-radius:16px; background:var(--muted); padding:3px; flex:none }
[role=switch] span { display:block; background:white; width:15px; height:15px; border-radius:50%; transition:transform .16s }
[aria-checked=true] { background:var(--solid) }
[aria-checked=true] span { transform:translateX(15px) }
p,details { font-size:13px; line-height:1.65; color:var(--secondary); margin:10px 0; user-select:text }
summary { cursor:pointer; color:var(--muted); user-select:none }
code { font-size:12px }
.actions { flex-wrap:wrap; gap:4px; margin-left:-10px }
.actions .plain { padding:8px 10px }
.actions svg { width:15px }
.actions .ico:hover { color:var(--danger) }
</style>
