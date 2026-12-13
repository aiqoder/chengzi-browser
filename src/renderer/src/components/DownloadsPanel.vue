<script setup lang="ts">
import { computed, ref } from 'vue'
import { CircleAlert, Download as DownloadIcon, FileDown, FileText, FolderOpen, Pause, Play, Trash2, X } from 'lucide-vue-next'
import { act, downloads } from '@/stores/browser'
import { dayGroups, timeOf } from '@/lib/dayGroups'
import type { Download } from '../../../shared/browser-extra'

const props = defineProps<{ compact?: boolean; query?: string }>()
const labels = { progressing: '下载中', paused: '已暂停', interrupted: '下载中断', cancelled: '已取消', completed: '已完成' }
const running = (item: Download) => item.status === 'progressing' || item.status === 'paused'
const confirming = ref(false)
const filtered = computed(() => downloads.value.filter(d =>
  `${d.name} ${d.host} ${labels[d.status]}`.toLowerCase().includes(props.query?.trim().toLowerCase() || '')))
const groups = computed(() => props.compact ? [{ title: '', rows: filtered.value.slice(0, 5) }] : dayGroups(filtered.value))
const hasFinished = computed(() => downloads.value.some(d => !running(d)))
function size(bytes: number) {
  if (bytes < 1024) return `${Math.max(0, bytes)} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`
}
</script>

<template>
  <div :class="compact ? 'recent' : 'scroll-area'">
    <div class="column">
      <div v-if="!compact" class="row bar">
        <template v-if="confirming">
          清除此空间所有已结束的下载记录？文件将保留。<span class="spacer" />
          <button class="plain" @click="confirming = false">取消</button>
          <button class="primary" @click="act({ type: 'clear-downloads' }); confirming = false">确认清除</button>
        </template>
        <template v-else>
          <small>仅显示本次运行的下载。移除记录不会删除文件。</small><span class="spacer" />
          <button class="row plain" :disabled="!hasFinished" @click="confirming = true"><Trash2 />清除已结束的记录</button>
        </template>
      </div>
      <div v-if="!filtered.length" class="empty"><DownloadIcon />{{ query ? '未找到相关下载' : '此空间还没有下载记录' }}</div>
      <section v-for="group in groups" :key="group.title">
        <h2 v-if="group.title">{{ group.title }}</h2>
        <div v-for="item in group.rows" :key="item.id" class="row transfer card">
          <div class="file" :class="item.status">
            <FileDown v-if="running(item)" /><FileText v-else-if="item.status === 'completed'" /><CircleAlert v-else />
          </div>
          <div class="detail">
            <div class="clip" :title="item.name">{{ item.name }}</div>
            <small v-if="!compact" class="clip">{{ item.host }} · {{ timeOf(item.time) }}</small>
            <progress v-if="running(item)" :value="item.total > 0 ? item.received : undefined" :max="item.total || 1" :aria-label="item.name" />
            <small>{{ labels[item.status] }} · {{ size(item.received) }}{{ item.total > 0 && running(item) ? ` / ${size(item.total)}` : '' }}</small>
          </div>
          <template v-if="running(item)">
            <button class="ico" :title="item.status === 'paused' ? '继续下载' : '暂停下载'"
              @click="act({ type: 'download', id: item.id, operation: item.status === 'paused' ? 'resume' : 'pause' })">
              <Play v-if="item.status === 'paused'" /><Pause v-else />
            </button>
            <button class="ico" title="取消下载" @click="act({ type: 'download', id: item.id, operation: 'cancel' })"><X /></button>
          </template>
          <template v-else>
            <button v-if="item.status === 'completed'" class="ico" title="打开所在目录"
              @click="act({ type: 'download', id: item.id, operation: 'reveal' })"><FolderOpen /></button>
            <button class="ico" title="移除记录" @click="act({ type: 'download', id: item.id, operation: 'forget' })"><X /></button>
          </template>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.column { max-width:760px }
.transfer { padding:20px; margin-bottom:12px }
h2 { margin:20px 0 14px }
.file { display:grid; place-items:center; background:var(--soft); color:var(--muted); flex:none; border-radius:50%; width:46px; height:46px; margin-right:12px }
.file svg { width:22px; height:22px }
.file.progressing,.file.completed { color:var(--accent); background:var(--tint) }
.file.interrupted { color:var(--danger) }
.detail { flex:1; min-width:0; line-height:1.7; font-variant-numeric:tabular-nums }
.detail small { display:block }
progress { width:100%; display:block; height:6px; margin:6px 0; accent-color:var(--solid) }
.recent { overflow:auto; max-height:calc(100vh - 225px); border-bottom:1px solid var(--line) }
.recent .transfer { padding:10px 8px; margin:0; gap:4px; border-radius:10px }
.recent .transfer:hover { background:var(--soft) }
.recent .file { width:36px; height:36px; margin-right:6px }
.recent .empty { display:grid; justify-items:center; gap:14px; padding:32px 0; color:var(--muted) }
.recent .empty svg { width:32px; height:32px }
</style>
