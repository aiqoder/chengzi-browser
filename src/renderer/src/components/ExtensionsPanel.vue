<script setup lang="ts">
import PluginIcon from '@/components/PluginIcon.vue'
import PluginSettings from './PluginSettings.vue'
import { computed } from 'vue'
import { Pencil, Pin, PinOff, Puzzle, Download, Sparkles, Trash2 } from 'lucide-vue-next'
import { extensions, changeExtension, extensionBusy } from '@/stores/extensions'
defineEmits<{ plugin: [id?: string] }>()
const props = defineProps<{ query: string }>()
const filtered = computed(() => extensions.value.filter(item =>
  [item.name, item.description, item.id, ...item.matches, ...(item.exclude ?? [])].join(' ').toLowerCase().includes(props.query.trim().toLowerCase())))
</script>

<template>
  <div class="scroll-area">
    <div class="column">
      <div class="card intro">
        <div class="row bar">
          <h2 class="spacer">添加插件</h2>
          <button class="plain" :disabled="extensionBusy" @click="changeExtension({ type: 'import' })">导入 ZIP</button>
          <button class="row primary" @click="$emit('plugin')"><Sparkles />让 AI 编写</button>
        </div>
        <p>在聊天中告诉 AI 适用网站和想要的功能。AI 新建或修改的插件会自动信任并启用。导入 ZIP 后需手动启用。</p>
      </div>
      <div class="row bar">
        <h2>{{ query ? '搜索结果' : '已安装' }}</h2><small>{{ filtered.length }}</small>
        <span class="spacer" /><small v-if="extensionBusy" role="status">正在处理插件…</small>
      </div>
      <div v-if="!filtered.length" class="empty"><Puzzle />{{ query ? '没有匹配的插件' : '尚未添加插件' }}</div>
      <div v-else class="card">
        <article v-for="item in filtered" :key="item.id">
          <div class="row summary">
            <PluginIcon :icon="item.icon" :size="36" />
            <div class="spacer">
              <h2 class="clip" :title="item.name">{{ item.name }}</h2>
              <small>ID {{ item.id }} · 版本 {{ item.version }} · {{ item.enabled ? '已启用' : '已停用' }}</small>
            </div>
            <button v-if="item.settings || item.hasPopup" class="ico" :class="{ fixed: item.pinned }" :title="item.pinned ? '取消固定' : '固定到工具栏'"
              :disabled="extensionBusy" @click="changeExtension({ type: 'pin', id: item.id })">
              <PinOff v-if="item.pinned" /><Pin v-else />
            </button>
            <button role="switch" :aria-label="'启用 ' + item.name" :aria-checked="item.enabled" :disabled="extensionBusy"
              @click="changeExtension({ type: 'toggle', id: item.id })"><span /></button>
          </div>
          <p v-if="item.description">{{ item.description }}</p>
          <p v-if="item.error" class="failure" role="alert">{{ item.error }}</p>
          <p>生效范围　{{ item.matches.join('、') }}<br v-if="item.exclude?.length">
            <span v-if="item.exclude?.length">排除网址　{{ item.exclude.join('、') }}</span></p>
          <p>{{ item.hasContent ? '自动执行网页脚本' : '手动打开' }} · 可读写网页
            <strong v-if="item.hasNode" class="failure"> · 内置 Node.js 可访问本机文件并执行命令</strong>
          </p>
          <details v-if="item.settings">
            <summary>插件设置</summary>
            <PluginSettings :key="JSON.stringify(item.values)" :item="item" />
          </details>
          <div class="row actions">
            <button class="row plain edit" :disabled="extensionBusy" title="让 AI 修改此插件"
              @click="$emit('plugin', item.id)"><Pencil />去修改</button>
            <button class="row plain" :disabled="extensionBusy"
              @click="changeExtension({ type: 'export', id: item.id })"><Download />导出 ZIP</button>
            <span class="spacer" />
            <button class="ico" title="移除插件" :disabled="extensionBusy"
              @click="changeExtension({ type: 'remove', id: item.id })"><Trash2 /></button>
          </div>
        </article>
      </div>
    </div>
  </div>
</template>

<style scoped>
.bar { margin-top:24px; gap:10px; flex-wrap:wrap }
.intro { padding:18px 24px }
.intro .bar { margin:0 }
.intro p { margin-bottom:0 }
.intro button { padding:8px 12px; gap:6px }
.intro svg { width:16px; height:16px }
article { padding:20px 24px 14px; overflow-wrap:anywhere }
article + article { border-top:1px solid var(--line) }
.summary { gap:14px }
.summary .spacer { min-width:0 }

.fixed { color:var(--accent) }
[role=switch] { width:36px; height:21px; border-radius:16px; background:var(--muted); padding:3px; flex:none }
[role=switch] span { display:block; background:white; width:15px; height:15px; border-radius:50%; transition:transform .16s }
[aria-checked=true] { background:var(--solid) }
[aria-checked=true] span { transform:translateX(15px) }
p,details { font-size:13px; line-height:1.65; color:var(--secondary); margin:10px 0; user-select:text }
summary { cursor:pointer; color:var(--muted); user-select:none }

.actions { flex-wrap:wrap; gap:4px; margin-left:-10px }
.actions .plain { padding:8px 10px }
.actions .edit { color:var(--accent) }
.actions svg { width:15px }
.actions .ico:hover { color:var(--danger) }
</style>
