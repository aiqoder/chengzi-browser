<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { useIntervalFn, useResizeObserver } from '@vueuse/core'
import { ArrowUp, ChevronDown, Globe2, NotebookPen, Pencil, Plus, Search, Sparkles, Tv, X } from 'lucide-vue-next'
import { siBilibili, siGithub, siNotion, siYoutube, siZhihu, siWikipedia, siDouban, siBaidu } from 'simple-icons'
import { act, engine, engines, manage, model, navigate, saved, state } from '@/stores/browser'
import { chats } from '@/stores/conversations'
import { internalPages } from '../../../shared/browser-extra'
import { playerHome } from '../../../shared/addresses'
import UiButton from './ui/UiButton.vue'
import orchard from '@/assets/orchard.svg'
import { links, editLink, removeLink } from '@/stores/links'

const emit = defineEmits<{ ask: [text: string]; resume: [id: string] }>()
const recent = computed(() => chats.value.filter(c => c.turns.length && (!c.schedule || c.turns.length > 1))
  .sort((a, b) => b.updated - a.updated).slice(0, 3))
const now = ref(new Date())
useIntervalFn(() => { now.value = new Date() }, 30000)
const greeting = computed(() => {
  const h = now.value.getHours()
  return h < 6 ? '夜深了' : h < 11 ? '早上好' : h < 14 ? '中午好' : h < 18 ? '下午好' : '晚上好'
})
const ai = saved('home-ai', false)
const text = ref('')
const field = ref<HTMLTextAreaElement>()
const icons: Record<string, typeof siGithub> = {
  'github.com': siGithub, 'zhihu.com': siZhihu, 'bilibili.com': siBilibili,
  'youtube.com': siYoutube, 'notion.so': siNotion, 'wikipedia.org': siWikipedia,
  'douban.com': siDouban, 'baidu.com': siBaidu
}
const pageIcons: Record<string, typeof Globe2> = {
  [playerHome]: Tv, [internalPages.notes]: NotebookPen
}
const sites = computed(() => links.value.map(site => {
  const host = URL.parse(site.url)?.hostname.replace(/^www\./, '') ?? ''
  return { ...site, icon: icons[host], pageIcon: pageIcons[site.url], host }
}))
function mode(value: boolean) {
  ai.value = value
  nextTick(() => field.value?.focus())
}
function submit() {
  const q = text.value.trim()
  if (ai.value) {
    emit('ask', q)
    text.value = ''
  } else if (q) navigate(q)
  else field.value?.focus()
}
function enter(e: KeyboardEvent) {
  if (!e.isComposing && !e.shiftKey) { e.preventDefault(); submit() }
}
// 窗口或侧栏变化时按内容原始尺寸等比缩小，让首页内容始终完整且居中。
const root = ref<HTMLElement>()
const welcome = ref<HTMLElement>()
const frame = ref<{ width: number; height: number; scale: number }>()
const stageStyle = computed(() => {
  const value = frame.value
  return value && {
    width: `${value.width * value.scale}px`,
    height: `${value.height * value.scale}px`,
    transform: `scale(${value.scale})`
  }
})
function fit() {
  const box = root.value
  const content = welcome.value
  if (!box || !content) return
  const width = content.offsetWidth
  const height = content.offsetHeight
  if (!width || !height || !box.clientWidth || !box.clientHeight) return
  const scale = Math.floor(Math.min(1, box.clientWidth / width, box.clientHeight / height) * 1000) / 1000 || 1
  frame.value = { width, height, scale }
}
useResizeObserver([root, welcome], fit)
onMounted(fit)
</script>

<template>
  <section ref="root" class="home">
    <div class="stage" :style="stageStyle">
      <div ref="welcome" class="welcome">
        <img class="scene" :src="orchard" alt="橙子浏览器" draggable="false">
        <h1>{{ greeting }}，想探索什么？</h1>
        <form class="launch" @submit.prevent="submit">
          <textarea ref="field" v-model="text" rows="2" maxlength="12000" spellcheck="false"
            :placeholder="ai ? '问问橙子，例如「今天有哪些热点新闻？」' : '搜索网页或输入网址…'"
            @keydown.enter="enter" />
          <div class="row">
            <div class="modes">
              <button type="button" :class="{ selected: !ai }" @click="mode(false)"><Search />网页搜索</button>
              <button type="button" :class="{ selected: ai }" @click="mode(true)"><Sparkles />问 AI</button>
            </div>
            <span class="spacer" />
            <button v-if="ai" type="button" class="subtle" @click="manage('settings', 'model')">
              <span class="clip">{{ model?.model ?? '配置模型' }}</span><ChevronDown />
            </button>
            <label class="engine" title="地址栏搜索与助手的联网检索共用这个搜索引擎">
              <Globe2 />{{ engine }}<ChevronDown />
              <select v-model="engine" aria-label="搜索引擎">
                <option v-for="(_, key) in engines" :key="key">{{ key }}</option>
              </select>
            </label>
            <button class="send" :title="ai ? '询问橙子' : '前往'"><ArrowUp /></button>
          </div>
        </form>
        <div class="quick">
          <div v-for="(site, index) in sites" :key="site.url" class="quick-item">
            <button class="quick-open" :title="site.url + ' · 右键编辑'"
              @click="navigate(site.url)" @contextmenu.prevent="editLink(index)">
              <span class="tile">
                <component v-if="site.pageIcon" :is="site.pageIcon" class="page-icon" />
                <svg v-else-if="site.icon" viewBox="0 0 24 24" :fill="site.host === 'bilibili.com' ? '#fb7299' : '#' + site.icon.hex">
                  <path :d="site.icon.path" />
                </svg>
                <b v-else>{{ site.title[0].toUpperCase() }}</b>
              </span>
              <span class="clip">{{ site.title }}</span>
            </button>
            <button class="quick-remove" :title="`移除 ${site.title}`" :aria-label="`移除 ${site.title}`"
              @click.stop="removeLink(index)"><X /></button>
          </div>
          <button v-if="sites.length < 8" @click="editLink(-1)"><span class="tile add"><Plus /></span>添加</button>
        </div>
        <div class="resume">
          <section v-if="state.closed?.length">
            <strong>最近关闭</strong>
            <UiButton v-for="tab in state.closed.slice(0, 3)" :key="tab.id" block size="small" quaternary
              :title="tab.url" @click="act({ type:'restore-tab', id:tab.id })">
              <span class="clip">{{ tab.title }}</span>
            </UiButton>
          </section>
          <section>
            <strong>当前环境</strong>
            <UiButton block quaternary size="small" title="模型设置" @click="manage('settings', 'model')">
              <span class="clip">{{ model?.model ?? '配置模型' }}</span>
            </UiButton>
            <small>{{ state.tabs.length }} 个标签 · {{ state.groups.length }} 个标签页组</small>
          </section>
          <section v-if="recent.length">
            <strong>继续对话</strong>
            <UiButton v-for="chat in recent" :key="chat.id" block size="small" quaternary @click="emit('resume', chat.id)">
              <span class="clip">{{ chat.turns[0].prompt }}</span>
            </UiButton>
          </section>
        </div>
      </div>
    </div>
    <button class="custom" title="自定义快捷网站" @click="editLink(-2)"><Pencil />自定义</button>
  </section>
</template>

<style scoped>
.home { position:absolute; inset:0; display:grid; justify-items:center; align-items:safe center; overflow:auto; container-type:inline-size;
  background:radial-gradient(ellipse at 50% 38%,var(--glow),transparent 65%),var(--canvas) }
.stage { transform-origin:top left }
.welcome { width:min(664px,88cqw); padding:32px 0 max(66px,10vh); text-align:center; animation:rise .32s ease-out }
.scene { width:min(400px,82%); max-height:19vh; display:block; margin:auto; object-fit:contain }
h1 { font-size:clamp(23px,4.6cqw,30px); font-weight:650; letter-spacing:1px; margin:17px 0 29px }
.launch { border:1px solid var(--edge); background:var(--paper); border-radius:23px; padding:18px 16px 14px 18px; box-shadow:var(--shadow); transition:.2s }
.launch:focus-within { border-color:var(--focus); box-shadow:0 0 0 3px var(--tint),var(--shadow) }
textarea { width:100%; font-size:17px; line-height:1.55; border:0; outline:0; padding:1px 5px; resize:none; margin-bottom:10px }
.modes { display:flex; gap:2px; padding:4px; background:var(--soft); border-radius:12px }
.modes button,.subtle,.engine,.custom { display:flex; align-items:center; gap:6px; font-size:13px; color:var(--muted); padding:7px 12px; border-radius:9px; font-weight:500; white-space:nowrap }
.modes .selected { background:var(--paper); color:var(--accent); box-shadow:0 1px 5px var(--line) }
.engine,.subtle { position:relative; margin-right:12px; max-width:32%; cursor:pointer }
.engine:hover,.subtle:hover,.custom:hover { background:var(--soft); color:var(--ink) }
.engine select { position:absolute; inset:0; width:100%; opacity:0; cursor:pointer }
.engine svg:last-of-type,.subtle svg { width:13px }
.quick { margin:37px auto 0; display:flex; justify-content:center; gap:clamp(4px,1.6cqw,17px); flex-wrap:wrap }
.quick > button,.quick-open { width:66px; display:flex; flex-direction:column; align-items:center; gap:11px; color:var(--secondary); font-size:12px }
.quick-item { position:relative }
.quick .clip { max-width:100% }
.quick-remove { position:absolute; top:-7px; right:-3px; width:21px; height:21px; border-radius:50%; display:grid; place-items:center;
  background:var(--paper); border:1px solid var(--line); color:var(--muted); box-shadow:0 1px 4px var(--line); opacity:0; transition:.14s; z-index:1 }
.quick-remove svg { width:12px; height:12px; stroke-width:2.2 }
.quick-item:hover .quick-remove,.quick-item:focus-within .quick-remove { opacity:1 }
.quick-remove:hover { color:var(--danger); border-color:var(--danger) }
.tile { display:grid; place-items:center; width:50px; height:50px; border-radius:16px; background:var(--paper); box-shadow:0 2px 6px var(--line); border:1px solid var(--line); transition:.18s }
.tile svg { width:25px; height:25px }
.tile .page-icon { color:var(--accent) }
.tile b { color:var(--ec-accent); font-size:20px }
.quick-open:hover .tile { transform:translateY(-3px); box-shadow:0 5px 13px var(--line) }
.resume { display:flex; gap:14px; text-align:left; margin-top:30px; font-size:12px }
.resume section { min-width:0; flex:1; padding:12px; border:1px solid var(--ec-border); border-radius:14px; background:var(--paper) }
.resume strong,.resume small { display:block; margin:3px 7px 6px }
.resume .ui-btn { justify-content:flex-start; font-size:12px; color:var(--secondary) }
@container (width < 590px) { .resume { flex-direction:column } }
.add { background:var(--soft); border:1px dashed var(--edge); box-shadow:none; color:var(--muted) }
.add svg { width:21px; stroke-width:1.7px }
.custom { position:absolute; right:22px; bottom:18px; font-size:12px }
.custom svg { width:14px }
@container (width < 710px) {
  .quick { max-width:370px; gap:16px 18px }
  .modes button,.engine,.subtle { padding:6px; font-size:12px }
  .subtle { display:none }
  .engine svg:first-child { display:none }
}
@media (max-height:710px) {
  .welcome { padding:16px 0 48px }
  h1 { margin:8px 0 18px }
  .quick { margin-top:24px }
}
@media (hover:none) {
  .quick-remove { opacity:1 }
}
</style>
