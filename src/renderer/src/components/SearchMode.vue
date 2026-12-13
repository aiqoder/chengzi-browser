<script setup lang="ts">
import { ChevronDown, Globe2, GlobeLock } from 'lucide-vue-next'
import { searchMode } from '@/stores/browser'

const modes = { auto: '自动联网', always: '联网搜索', off: '关闭检索' }
</script>

<template>
  <label class="row network" :class="{ enabled: searchMode !== 'off' }"
    title="只读检索公开新闻和网页。搜索关键词可能发送至第三方，不附带标签页正文或对话历史。关闭检索不影响模型连接。">
    <GlobeLock v-if="searchMode === 'off'" /><Globe2 v-else />
    {{ modes[searchMode] }}<ChevronDown />
    <select v-model="searchMode" aria-label="联网检索模式">
      <option v-for="(name, id) in modes" :key="id" :value="id">{{ name }}</option>
    </select>
  </label>
</template>

<style scoped>
.network { position:relative; flex:none; color:var(--secondary); gap:4px; padding:6px; font-size:12px; border-radius:8px }
.enabled { color:var(--accent); background:var(--tint) }
.network svg { width:14px; height:14px }
.network select { position:absolute; inset:0; opacity:0; width:100% }
.network:focus-within { outline:2px solid var(--focus) }
</style>
