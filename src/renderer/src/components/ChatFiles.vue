<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  Copy, FileArchive, FileAudio, FileCode, FileImage, FileSpreadsheet, FileText, FileVideo,
  Folder, FolderOpen, Presentation
} from 'lucide-vue-next'
import type { TimelineStep } from '../../../shared/types'
import { size } from '@/lib/fileSize'
import { copy, revealFile } from '@/stores/browser'

const props = defineProps<{ steps: TimelineStep[]; workspace?: string }>()
const expanded = ref(false)
const kinds = [
  { match: /^(png|jpe?g|gif|webp|svg|avif|bmp|tiff?)$/, icon: FileImage, color: 'violet' },
  { match: /^(mp4|mov|mkv|webm|avi|m4s|flv)$/, icon: FileVideo, color: 'pink' },
  { match: /^(mp3|wav|aac|m4a|flac|ogg|opus)$/, icon: FileAudio, color: 'teal' },
  { match: /^(csv|tsv|xlsx?|ods)$/, icon: FileSpreadsheet, color: 'green' },
  { match: /^(pptx?|odp)$/, icon: Presentation, color: 'orange' },
  { match: /^(zip|rar|7z|gz|tar|xz)$/, icon: FileArchive, color: 'amber' },
  { match: /^(html?|css|[jt]sx?|vue|py|json|xml|sh|sql)$/, icon: FileCode, color: 'cyan' }
]
const files = computed(() => {
  const unique = new Map<string, NonNullable<TimelineStep['output']>>()
  for (const { status, output } of props.steps) {
    if (status === 'done' && output?.path) unique.set(output.path, output)
  }
  return Array.from(unique.values(), ({ path, bytes, directory }) => {
    const parts = path.split(/[/\\]/)
    const name = parts.pop()!
    const parent = props.workspace === path.slice(0, -name.length - 1) ? '' : parts.pop()
    const ext = name.match(/\.([a-z0-9]{1,12})$/i)?.[1].toLowerCase() || ''
    const kind = directory ? { icon: Folder, color: 'amber' }
      : kinds.find(item => item.match.test(ext)) ?? { icon: FileText, color: ext === 'pdf' ? 'orange' : 'blue' }
    const type = directory ? '文件夹' : ext.toUpperCase() || '文件'
    const detail = bytes == null ? type : `${type} · ${size(bytes)}`
    return { path, name, parent, detail, ...kind }
  })
})
</script>

<template>
  <div v-if="files.length" class="files">
    <div v-for="file in expanded ? files : files.slice(-3)" :key="file.path" class="file">
      <button type="button" class="reveal" :title="'在文件夹中显示\n' + file.path"
        :aria-label="'在文件夹中显示 ' + file.name" @click="revealFile(file.path, workspace)">
        <component :is="file.icon" class="kind" :style="{ color: 'var(--ec-icon-' + file.color + ')' }" />
        <span class="info">
          <b class="clip">{{ file.name }}</b>
          <span class="meta clip">{{ file.detail }}<template v-if="file.parent"> · {{ file.parent }}/</template></span>
        </span>
        <FolderOpen />
      </button>
      <button type="button" class="copy" title="复制完整路径" :aria-label="'复制路径 ' + file.name" @click="copy(file.path)">
        <Copy />
      </button>
    </div>
    <button v-if="files.length > 3" type="button" class="more" :aria-expanded="expanded" @click="expanded = !expanded">
      {{ expanded ? '收起文件' : `显示其余 ${files.length - 3} 个文件` }}
    </button>
  </div>
</template>

<style scoped>
.files { display: grid; grid-template-columns: minmax(0, 1fr); gap: 5px; color: var(--ec-fg-muted) }
.file { display: flex; align-items: center; border: 1px solid var(--ec-border); border-radius: 9px; background: var(--ec-canvas-inset) }
.file button { display: flex; align-items: center; padding: 8px; border-radius: 8px; color: inherit }
.file button:hover, .file button:focus-visible { color: var(--ec-accent); background: color-mix(in srgb, currentColor 7%, transparent) }
.reveal { flex: 1; min-width: 0; gap: 8px; text-align: left }
.info { display: grid; min-width: 0; flex: 1; line-height: 1.45 }
.info b { font-weight: 550; font-size: 12px; color: var(--ec-fg) }
.meta { font-size: 10px; font-variant-numeric: tabular-nums }
.file svg { flex: none; width: 15px; height: 15px }
.file .kind { width: 21px; height: 21px }
.copy { margin-right: 3px }
.more { justify-self: start; color: var(--ec-accent); font-size: 11px }
</style>
