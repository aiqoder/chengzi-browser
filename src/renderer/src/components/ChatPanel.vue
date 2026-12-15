<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import {
  Activity, ArrowUp, CalendarClock, MessageCircle, ChevronDown, Copy, FileText, History, ImagePlus, LoaderCircle, MessageSquarePlus, MousePointer2, Video,
  Newspaper, NotebookPen, PanelRightClose, RefreshCw, ScanText, Search, Settings2, Sparkles, Square, Trash2, X, FolderOpen, ArrowDown
} from 'lucide-vue-next'
import { applyEvent } from '../../../shared/turn'
import type { Chat, ChatRequest, ImageAttachment, ScheduledTask, Turn } from '../../../shared/types'
import { active, api, cleanError, copy, engine, engines, manage, model, navigate, notes, panel, profile, searchURL, toast } from '@/stores/browser'
import { chats, defaults, forget, persist, service } from '@/stores/conversations'
import { IMAGE_TYPES, MAX_IMAGES, imageURL, toAttachment, toThumbnail } from '@/lib/image'
import SchedulePanel from './SchedulePanel.vue'
import BackgroundTasks from './composer/BackgroundTasks.vue'
import EditorCm from './composer/EditorCm.vue'
import ModelPicker from './composer/ModelPicker.vue'
import UiButton from './ui/UiButton.vue'
import TurnTimeline from './TurnTimeline.vue'
import AnswerBody from './AnswerBody.vue'
import orange from '@/assets/orange.svg'

const emit = defineEmits<{ find: [text: string] }>()
const tools = computed(() => model.value?.provider === 'openai' || model.value?.provider === 'anthropic')
const inFlight = new Map<string, { turn: Turn; owner: Chat }>()
const list = computed(() => chats.value.filter(c => c.profile === profile.value).sort((a,b) => b.updated - a.updated))
const section = ref<'chat' | 'tasks'>('chat')
const current = ref('')
const chat = computed(() => list.value.find(c => c.id === current.value))
const readonly = computed(() => !!chat.value && (!model.value || chat.value.service !== service.value))
const pending = ref(new Set<string>())
const progress = ref<Record<string, string>>({})
const running = computed(() => chat.value?.turns.find(t => pending.value.has(t.id)))
const input = ref<InstanceType<typeof EditorCm>>()
const flow = ref<HTMLElement>()
const draft = ref('')
const menu = ref<'history' | 'workspace' | 'model' | ''>('')
const historyQuery = ref('')
const historyInput = ref<HTMLInputElement>()
const historyMatches = computed(() => {
  const keyword = historyQuery.value.trim().toLowerCase()
  if (!keyword) return list.value
  return list.value.filter(c =>
    `${c.name} ${c.turns.map(t => t.prompt).join(' ')}`.toLowerCase().includes(keyword))
})
const skills = ref<{name: string; description: string}[]>([])
const selectedSkills = ref<string[]>([])
const shots = ref<ImageAttachment[]>([])
const vision = ref(false)
/** pi 目录声明的上下文窗口；null 表示查不到，回退默认值。 */
const modelContext = ref<number | null>(null)
/** 目录声明的最大输出上限；null 表示查不到，不额外限制。 */
const modelOutput = ref<number | null>(null)
const fileInput = ref<HTMLInputElement>()
const uploading = ref(false)
const recent = ref({ home: '', paths: [] as string[] })
const fresh = ref(defaults())
const options = computed(() => chat.value?.settings ?? fresh.value)
const expanded = ref(new Set<string>())
const unread = ref(false)
const positions = new Map<string, number>()
let pinned = true
const time = (stamp: number) => stamp ? new Date(stamp).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}) : ''
const shorten = (path: string) => recent.value.home && (path === recent.value.home || path.startsWith(recent.value.home + '/') || path.startsWith(recent.value.home + '\\'))
  ? '~' + path.slice(recent.value.home.length) : path
const usage = computed(() => (chat.value?.turns.at(-1)?.tokens ?? 0) + draft.value.length)
const privateMode = computed(() => !!profile.value?.startsWith('private_'))
/** 未显式选目录时的默认工作目录：下载/日期/会话id。新会话还没有 id，先给目录样式。 */
const defaultWorkspace = computed(() => shorten(`~/.chengzi-browser/downloads/${new Date().toISOString().slice(0, 10)}/${chat.value?.id ?? '<会话id>'}`))
const names = { open: '打开网址', search: '联网搜索', find: '页内查找' }

function focus() { nextTick(() => { if (section.value === 'chat') input.value?.focus() }) }
function closeHistory() {
  menu.value = ''
  historyQuery.value = ''
}
function toggleHistory() {
  menu.value = menu.value === 'history' ? '' : 'history'
  historyQuery.value = ''
  if (menu.value === 'history') nextTick(() => historyInput.value?.focus())
}
function selectSection(value: 'chat' | 'tasks') {
  menu.value = ''
  if (section.value === value) return
  if (value === 'tasks') remember()
  section.value = value
  if (value === 'chat') { restore(); focus() }
}
function composeTask(task?: ScheduledTask, example = '') {
  if ((draft.value || shots.value.length) && !window.confirm('聊天里还有未发送的内容，清空并开始新对话吗？')) return
  section.value = 'chat'
  newChat()
  draft.value = task ? `请修改定时任务「${task.title}」（ID ${task.id}），` : '请创建一个定时任务，' + example
}
async function refreshOptions() {
  const key = service.value
  try {
    const [items, folders] = await Promise.all([api.skills(), api.recent()])
    if (key !== service.value) return
    skills.value = items
    recent.value = folders
  } catch (error) { toast(cleanError(error)) }
}
watch([service, panel], () => { if (panel.value && model.value) void refreshOptions() }, { immediate: true })
watch([model, panel], async ([config, visible], _, onCleanup) => {
  if (!visible || !config) {
    if (!config) { vision.value = false; modelContext.value = null; modelOutput.value = null }
    return
  }
  let stale = false
  onCleanup(() => { stale = true })
  try {
    const result = await api.capabilities()
    if (stale) return
    vision.value = result.vision
    modelContext.value = result.contextWindow
    modelOutput.value = result.maxOutput
  } catch {
    if (!stale) { vision.value = false; modelContext.value = null; modelOutput.value = null }
  }
}, { immediate: true })
watch(options, (value, old) => {
  if (value === old && chat.value) persist(chat.value, true)
}, { deep: true })
async function workspace(path?: string | null) {
  const p = profile.value
  if (!p || running.value || !tools.value || readonly.value) return
  const target = options.value
  menu.value = ''
  if (chat.value && !window.confirm('切换工作目录后，之前对话里引用的相对路径会按新目录解析。继续吗？')) return
  try {
    const selected = path === null ? null : await api.workspace(p, path)
    if (target !== options.value || running.value || (!selected && path !== null)) return
    target.workspace = selected
    recent.value = await api.recent()
  } catch (error) { toast(cleanError(error)) }
}
function drop(e: DragEvent) {
  const files = [...(e.dataTransfer?.files ?? [])]
  const images = files.filter(file => file.type.startsWith('image/'))
  if (images.length) {
    e.preventDefault()
    e.stopPropagation()
    menu.value = ''
    void attach(images)
    return
  }
  const file = files[0]
  if (!file) return
  e.preventDefault()
  e.stopPropagation()
  const path = api.droppedDirectory(file)
  if (path) void workspace(path)
}

async function attach(files: File[]) {
  menu.value = ''
  if (!files.length || uploading.value || running.value || readonly.value) return
  if (!vision.value) return toast('当前模型不支持图片输入，请在模型设置中确认或更换模型')
  const room = MAX_IMAGES - shots.value.length
  if (room <= 0) return toast(`每条消息最多 ${MAX_IMAGES} 张图片`)
  uploading.value = true
  try {
    const picked = await Promise.all(files.slice(0, room).map(toAttachment))
    shots.value.push(...picked)
    if (files.length > room) toast(`每条消息最多 ${MAX_IMAGES} 张图片，已保留前 ${room} 张`)
  } catch (error) { toast(cleanError(error)) }
  finally { uploading.value = false }
}

function paste(e: ClipboardEvent) {
  const files = [...(e.clipboardData?.files ?? [])].filter(file => file.type.startsWith('image/'))
  if (!files.length) return
  e.preventDefault()
  void attach(files)
}

function pickFiles() {
  if (!vision.value) return toast('当前模型不支持图片输入，请在模型设置中确认或更换模型')
  fileInput.value?.click()
}

function pickedFiles(e: Event) {
  const input = e.target as HTMLInputElement
  const files = [...(input.files ?? [])]
  input.value = ''
  void attach(files)
}
function remember() {
  if (section.value === 'chat' && chat.value && flow.value) positions.set(chat.value.id, flow.value.scrollTop)
}
function restore() {
  const top = positions.get(current.value)
  unread.value = false
  nextTick(() => {
    if (section.value !== 'chat' || !flow.value) return
    flow.value.scrollTop = top ?? flow.value.scrollHeight
    onScroll()
  })
}
function onScroll() {
  const el = flow.value
  pinned = !el || el.scrollHeight - el.scrollTop - el.clientHeight <= 40
  if (pinned) unread.value = false
}
function newChat() {
  remember()
  fresh.value = defaults()
  selectedSkills.value = []
  shots.value = []
  unread.value = false
  current.value = ''
  draft.value = ''
  menu.value = ''
  if (panel.value) focus()
}
function launch(question = '') {
  panel.value = true
  if (question) {
    section.value = 'chat'
    newChat()
    if (model.value) void send(question)
    else draft.value = question
  }
  focus()
}
function resume(id: string) {
  const selected = list.value.find(item => item.id === id)
  if (!selected) return
  panel.value = true
  openChat(selected)
  section.value = 'chat'
  focus()
}
defineExpose({ launch, resume })
watch([profile, service], ([space], [previous]) => {
  const unsent = space === previous ? draft.value : ''
  newChat()
  draft.value = unsent
}, { immediate: true })
watch(panel, visible => { if (!visible) { remember(); menu.value = '' } else restore() })
function scroll(force = true) {
  if (!panel.value || section.value !== 'chat') return
  if (!force && !pinned) { unread.value = true; return }
  pinned = true
  unread.value = false
  nextTick(() => { if (flow.value) flow.value.scrollTop = flow.value.scrollHeight })
}
function openChat(c: Chat) {
  remember()
  current.value = c.id
  closeHistory()
  draft.value = ''
  selectedSkills.value = []
  shots.value = []
  restore()
}
function remove(c: Chat) {
  c.turns.forEach(t => { if (pending.value.has(t.id)) api.stop(t.id) })
  forget(c)
  positions.delete(c.id)
  if (current.value === c.id) newChat()
}
function execute(turn: Turn) {
  const action = turn.action
  if (!action) return
  if (action.type === 'find') emit('find', action.value)
  else navigate(action.type === 'search' ? searchURL(action.value) : action.value, true, false)
  turn.action = undefined
  if (chat.value) persist(chat.value, true)
}
function clickLink(e: MouseEvent) {
  const link = (e.target as HTMLElement).closest('a')
  if (!link) return
  e.preventDefault()
  navigate(link.href, true, false)
}
function saveNote(text: string) {
  notes.value.unshift({ text, time: Date.now(), profile: profile.value! })
  toast('已保存到笔记')
}
const unsubscribe = api.onChat(event => {
  const flight = inFlight.get(event.id)
  if (!flight) return
  const { turn, owner } = flight
  applyEvent(turn, event)
  if (event.type === 'end') {
    pending.value.delete(event.id)
    delete progress.value[event.id]
    inFlight.delete(event.id)
  }
  if (event.type === 'status') progress.value[event.id] = event.value
  owner.updated = Date.now()
  persist(owner, event.type === 'end')
  if (chat.value === owner) scroll(false)
})
onUnmounted(unsubscribe)
function toggleStep(turn: Turn, id: string) {
  const step = turn.steps.find(s => s.id === id)
  if (!step || !chat.value) return
  step.expanded = !step.expanded
  persist(chat.value)
}
function collapse(turn: Turn, key: 'collapsed' | 'planCollapsed', value: boolean) {
  turn[key] = value
  if (chat.value) persist(chat.value)
}

async function send(value = draft.value, retry?: Turn) {
  const text = value.trim()
  const images = (retry ? retry.images : shots.value)?.map(image => ({ ...image }))
  const hasImages = !!images?.length
  // 只发图片也允许；此时给模型一句默认指令。
  const prompt = text || (hasImages ? '请看图片。' : '')
  if (!profile.value || !prompt || running.value || readonly.value) return
  if (!model.value) return toast('请先选择或配置模型')
  if (hasImages && !vision.value) return toast('当前模型不支持图片输入，请在模型设置中确认或更换模型')
  if (prompt.length > 12000) return toast('每条消息最多 12000 字符')
  if (!chat.value) {
    const id = crypto.randomUUID()
    chats.value.unshift({ id, profile: profile.value, service: service.value, name: model.value.model,
      turns: [], settings: { ...fresh.value }, updated: Date.now() })
    current.value = id
  }
  menu.value = ''
  const c = chat.value!
  const id = crypto.randomUUID()
  const completed = c.turns.filter(t => !t.error && t.text && t !== retry)
  const history: ChatRequest['history'] = completed.slice(-6)
    .flatMap(t => [{ role: 'user' as const, content: t.prompt.slice(0, 6000) },
      { role: 'assistant' as const, content: t.text.slice(0, 6000) }])
  // 会话里存缩略图，发送给模型的是完整压好的图片。
  const thumbnails = images?.length
    ? await Promise.all(images.map(image => toThumbnail(image)))
    : images
  c.turns.push({ id, prompt, text: '', steps: [], images: thumbnails,
    skills: [...(retry?.skills ?? selectedSkills.value)], started: Date.now() })
  const turn = c.turns.at(-1)!
  inFlight.set(id, { turn, owner: c })
  persist(c, true)
  pending.value.add(id)
  draft.value = ''
  selectedSkills.value = []
  shots.value = []
  scroll()
  try {
    await api.ask({ id, prompt, images, history, skippedMessages: Math.max(0, completed.length - 6) * 2,
      engine: engines[engine.value], ...c.settings, sessionId: c.id,
      profile: c.profile, service: c.service, skills: [...turn.skills] })
  } catch (error) {
    turn.error = cleanError(error)
    turn.duration = Date.now() - turn.started
    persist(c, true)
    pending.value.delete(id)
    inFlight.delete(id)
  }
}
</script>

<template>
  <aside class="ai-panel" @keydown.esc="menu ? closeHistory() : undefined">
    <header class="row">
      <img :src="orange" width="25" alt="">
      <nav class="row" aria-label="助手视图">
        <button class="row" :aria-pressed="section === 'chat'" @click="selectSection('chat')"><MessageCircle />聊天</button>
        <button class="row" :aria-pressed="section === 'tasks'" @click="selectSection('tasks')"><CalendarClock />定时任务</button>
      </nav>
      <span class="spacer" />
      <template v-if="section === 'chat'">
        <button class="ico" title="新对话" @click="newChat"><MessageSquarePlus /></button>
        <button class="ico" title="历史对话" @click="toggleHistory"><History /></button>
      </template>
      <button class="ico" title="收起助手" @click="panel = false"><PanelRightClose /></button>
    </header>
    <template v-if="section === 'tasks'">
      <SchedulePanel v-if="profile && !privateMode" :key="profile" :profile="profile" @compose="composeTask" @result="resume" />
      <p v-else class="flow muted">隐私空间不保存定时任务。请切换到普通空间后创建。</p>
    </template>
    <div v-show="section === 'chat'" class="chat-view">
    <UiButton v-if="chat" class="title" quaternary size="small" @click="toggleHistory">
      <strong class="clip">{{ chat.turns[0]?.prompt }}</strong><ChevronDown />
    </UiButton>
    <div v-if="menu === 'history'" class="history-list">
      <div class="history-head row">
        <strong>历史对话</strong><span class="spacer" /><button class="ico" title="关闭" @click="closeHistory"><X /></button>
      </div>
      <label class="history-search row">
        <Search /><input ref="historyInput" v-model="historyQuery" placeholder="搜索历史对话" aria-label="搜索历史对话"
          autocomplete="off" spellcheck="false" @keydown.esc.stop="historyQuery ? historyQuery = '' : closeHistory()">
        <button v-if="historyQuery" class="ico" title="清空搜索" @click="historyQuery = ''"><X /></button>
      </label>
      <div class="history-body">
        <template v-if="!list.length">
          <p class="muted">当前空间还没有对话。</p>
          <UiButton size="small" @click="closeHistory(); focus()">开始提问</UiButton>
        </template>
        <div v-else-if="!historyMatches.length" class="history-empty">
          <p class="muted">没有匹配的对话。</p>
          <UiButton size="small" @click="historyQuery = ''">清空搜索</UiButton>
        </div>
        <div v-for="c in historyMatches" :key="c.id" class="row entry">
          <button class="clip" @click="openChat(c)">{{ c.turns[0]?.prompt }}<small>{{ c.name }} · {{ c.turns.length }} 轮
            {{ c.turns.some(t => pending.has(t.id)) ? ' · 运行中' : '' }}</small></button>
          <button class="ico" title="删除对话" @click="remove(c)"><Trash2 /></button>
        </div>
      </div>
    </div>
    <div ref="flow" class="flow" @click="closeHistory" @scroll="onScroll">
      <div v-if="!chat" class="intro">
        <img :src="orange" width="48" alt="">
        <h2>你好，我是橙子</h2>
        <template v-if="!model">
          <p>请先在下方选择模型，或在设置中添加模型服务。</p>
          <button class="suggest" @click="manage('settings', 'model')"><Settings2 />配置模型服务</button>
        </template>
        <template v-else-if="active?.url && !active.error">
          <p>我可以阅读网页、检查视频，也能按你的要求点击和填写。操作前会请你确认。</p>
          <div class="row page-context"><span class="clip">{{ active.title }}</span></div>
          <button class="suggest" @click.stop="send('请总结当前网页的要点，用简短的列表回答。')"><FileText />总结当前网页</button>
          <button class="suggest" @click.stop="send('请概括选中文字的要点。')"><ScanText />概括选中文字</button>
          <button class="suggest" @click.stop="send('查看当前网页有哪些可操作的控件，按用途简要列出，不要点击。')"><MousePointer2 />查看可操作的控件</button>
          <button class="suggest" @click.stop="send('检查当前网页的音视频、播放状态和分辨率，说明哪些可以直接下载，先不要下载。')"><Video />识别音视频与下载方式</button>
          <button class="suggest" @click.stop="send('检查当前网页的加载耗时、慢请求和控制台错误计数，区分观测结果和推测。')"><Activity />分析页面加载情况</button>
        </template>
        <template v-else>
          <p>告诉我想打开的网址和要完成的任务，或直接向我提问。</p>
          <button class="suggest" @click.stop="send('查询今天有哪些热点新闻')"><Newspaper />今天有哪些热点新闻？</button>
          <button class="suggest" @click.stop="draft = '打开 '; focus()"><MousePointer2 />打开网页并执行任务…</button>
          <button class="suggest" @click.stop="draft = '搜索 '; focus()"><Sparkles />帮我搜索…</button>
        </template>
      </div>
      <article v-for="turn in chat?.turns" :key="turn.id">
        <div v-if="turn.images?.length" class="asked-shots">
          <img v-for="(image, index) in turn.images" :key="index" :src="imageURL(image)" alt="随消息发送的图片" />
        </div>
        <div class="question" :class="{ folded: !expanded.has(turn.id) }">{{ turn.prompt }}</div>
        <div class="meta">
          <UiButton v-if="turn.prompt.length > 160 || turn.prompt.split('\n').length > 6" size="tiny" quaternary
            @click="expanded.has(turn.id) ? expanded.delete(turn.id) : expanded.add(turn.id)">{{ expanded.has(turn.id) ? '收起' : '展开' }}</UiButton>
          {{ time(turn.started) }}
        </div>
        <div class="row by"><img :src="orange" width="20" alt="">橙子 <span class="muted clip">{{ chat?.name }}</span></div>
        <div class="answer">
        <TurnTimeline :steps="turn.steps" :plan="turn.plan" :running="pending.has(turn.id)"
          :collapsed="turn.collapsed" :plan-collapsed="turn.planCollapsed"
          @update:collapsed="collapse(turn, 'collapsed', $event)" @update:plan-collapsed="collapse(turn, 'planCollapsed', $event)"
          @toggle="toggleStep(turn, $event)" @retry="send(turn.prompt, turn)" />
        <AnswerBody v-if="turn.text" :text="turn.text" :running="pending.has(turn.id)" @click="clickLink" />
        <div v-if="turn.error" class="failure">{{ turn.error }}</div>
        <div v-if="turn.action" class="action">
          <b>{{ names[turn.action.type] }}</b><p dir="ltr">{{ turn.action.value }}</p>
          <button class="primary" @click="execute(turn)">确认执行</button>
          <button class="plain" @click="turn.action = undefined; chat && persist(chat, true)">取消</button>
        </div>
        <div v-if="pending.has(turn.id) && !turn.steps.length && !turn.plan?.length" class="row muted"><LoaderCircle class="spin" />{{ progress[turn.id] || '处理中…' }}</div>
        <div v-else-if="!pending.has(turn.id)" class="row tools">
          <button v-if="turn.text" class="ico" title="复制回答" @click="copy(turn.text)"><Copy /></button>
          <button v-if="turn.text" class="ico" title="保存笔记" @click="saveNote(turn.text)"><NotebookPen /></button>
          <button v-if="!readonly && !running" class="ico" title="重新提问（按需读取当前网页）" @click="send(turn.prompt, turn)"><RefreshCw /></button>
          <span class="spacer" />
          <small v-if="turn.tokens">{{ turn.tokens }} tokens · </small>
          <small v-if="turn.started && turn.duration !== undefined">{{ (turn.duration / 1000).toFixed(1) }}s</small>
        </div>
        </div>
      </article>
    </div>
    <BackgroundTasks v-if="chat" :key="chat.id" :profile="chat.profile" :session-id="chat.id" :visible="section === 'chat'" />
    <footer v-if="readonly"><p class="muted">模型服务已变更，原会话只读。</p><button class="primary" @click="newChat">开始新对话</button></footer>
    <footer v-else @dragover.prevent @drop.capture="drop">
      <UiButton v-if="unread && !menu" class="unread" size="tiny" @click="scroll()"><ArrowDown />新内容</UiButton>
      <div v-if="menu === 'workspace'" class="composer-menu">
        <UiButton block @click="workspace()">选择工作目录…</UiButton>
        <p class="muted">不选时每个会话自动使用 <code>下载/日期/会话id</code> 作为工作目录，下载的文件和转码产物都落在那里。选择后仅该会话生效</p>
        <UiButton v-for="path in recent.paths" :key="path" block quaternary size="small" :title="path"
          @click="workspace(path)"><span class="clip">{{ shorten(path) }}</span></UiButton>
        <UiButton v-if="options.workspace" size="small" @click="workspace(null)">移除工作目录</UiButton>
      </div>
      <div class="composer" @paste.capture="paste">
        <div v-if="shots.length" class="row shots">
          <figure v-for="(image, index) in shots" :key="index">
            <img :src="imageURL(image)" alt="待发送的图片" />
            <button type="button" class="rm" title="移除图片" @click="shots.splice(index, 1)"><X /></button>
          </figure>
        </div>
        <div class="row attachments">
          <UiButton v-if="tools" size="tiny" class="folder" quaternary :disabled="!!running"
            :title="options.workspace || `默认工作目录：${defaultWorkspace}`" @click="menu = menu === 'workspace' ? '' : 'workspace'">
            <FolderOpen /><span class="clip">{{ options.workspace ? shorten(options.workspace) : '默认目录' }}</span>
          </UiButton>
          <UiButton size="tiny" quaternary class="vision" :loading="uploading"
            :disabled="!!running || !vision || shots.length >= MAX_IMAGES"
            :title="vision ? '添加图片（也可粘贴或拖入）' : '当前模型不支持图片输入'"
            @click="pickFiles">
            <ImagePlus /><span v-if="shots.length" class="clip">{{ shots.length }}/{{ MAX_IMAGES }}</span>
          </UiButton>
          <input ref="fileInput" type="file" :accept="IMAGE_TYPES.join(',')" multiple hidden @change="pickedFiles" />
        </div>
        <EditorCm :key="current + service + profile" ref="input" v-model="draft" :skills="model ? skills : []"
          @focus="closeHistory" @selected="selectedSkills = $event" @submit="send()" />
        <div class="row controls">
          <ModelPicker :open="menu === 'model'" :disabled="!!running"
            v-model:thinking="options.thinking" v-model:context-window="options.contextWindow"
            v-model:max-output="options.maxOutput"
            :context-limit="modelContext" :output-limit="modelOutput"
            @update:open="menu = $event ? 'model' : ''" />
          <span class="spacer" />
          <small v-if="tools" :class="{ high: usage > options.contextWindow * .8 }" title="上一轮 token 用量与输入估算 / 上下文窗口">≈{{ (usage/1000).toFixed(1) }}/{{ options.contextWindow/1000 }}K</small>
          <UiButton v-if="running" class="submit stop" title="停止" @click="api.stop(running.id)"><Square fill="currentColor" /></UiButton>
          <UiButton v-else class="submit" type="primary" title="发送"
            :disabled="!model || (!draft.trim() && !shots.length) || uploading" @click="send()"><ArrowUp /></UiButton>
        </div>
      </div>
      <div v-if="model" class="tip">{{ privateMode ? '隐私会话不保存 · ' : '' }}点击和填写前需确认 · Enter 发送 · Shift + Enter 换行</div>
    </footer>
    </div>
  </aside>
</template>

<style scoped>
.ai-panel { height:100%; display:flex; flex-direction:column; position:relative; background:var(--paper); border-left:1px solid var(--line); min-width:0; container-type:inline-size }
header { padding:9px 12px 9px 16px; border-bottom:1px solid var(--line); gap:3px }
nav { margin-left:6px; gap:2px }
nav button { padding:7px 10px; gap:5px; font-size:13px; color:var(--secondary); border-radius:9px; white-space:nowrap }
nav button:hover { background:var(--hover) }
nav button[aria-pressed=true] { background:var(--tint); color:var(--accent); font-weight:600 }
nav svg { width:15px; height:15px }
@container (width < 370px) { nav button { padding:7px } header { padding-inline:9px } }
.chat-view { display:flex; flex-direction:column; min-height:0; flex:1 }
.title { align-self:flex-start; max-width:calc(100% - 24px); margin:8px 12px 0; font-size:13px }
.title svg { width:13px }
.history-list { position:absolute; inset:53px 0 0; background:var(--paper); z-index:2; display:flex; flex-direction:column; min-height:0 }
.history-head { flex:none; padding:14px 20px 8px }
.history-search { flex:none; margin:0 20px 10px; padding:0 8px 0 12px; gap:8px; height:36px; border-radius:12px; background:var(--soft); color:var(--muted) }
.history-search:focus-within { background:var(--paper); box-shadow:0 0 0 2px var(--focus) }
.history-search svg { width:15px; height:15px }
.history-search input { flex:1; height:100%; color:var(--ink); font-size:13px }
.history-search .ico { width:26px; height:26px }
.history-body { flex:1; min-height:0; overflow:auto; padding:0 20px 14px }
.history-body > p { margin:0 0 12px }
.history-empty { display:grid; justify-items:center; gap:12px; padding:40px 0; text-align:center }
.history-empty p { margin:0 }
.entry { text-align:left; padding:10px; width:100%; color:var(--secondary); border-radius:9px }
.entry:hover,.suggest:hover { background:var(--soft) }
.entry .clip { flex:1; text-align:left }
.entry small { display:block; margin-top:5px; color:var(--muted) }
.flow { flex:1; padding:16px 14px; overflow:auto; user-select:text; overflow-wrap:anywhere }
.intro { margin:clamp(12px,4vh,44px) 2px 24px }
.intro h2 { font-size:22px; margin:13px 0 9px }
.intro p,.action p { color:var(--muted); line-height:1.8; margin:6px 0 20px }
.page-context { font-size:12px; color:var(--secondary); margin:0 2px 12px }
.page-context::before { content:''; width:6px; height:6px; border-radius:50%; background:var(--accent); flex:none }
.suggest { display:flex; align-items:center; width:100%; padding:13px; gap:10px; font-size:13px; border:1px solid var(--line); margin-top:9px; border-radius:12px }
.suggest svg { color:var(--accent) }
article { margin-bottom:16px }
.question { white-space:pre-wrap; width:fit-content; max-width:88%; margin-left:auto; padding:9px 13px; background:var(--tint); border-radius:12px 12px 4px; line-height:1.65 }
.folded { display:-webkit-box; -webkit-line-clamp:6; -webkit-box-orient:vertical; overflow:hidden }
.asked-shots { display:flex; flex-wrap:wrap; gap:6px; justify-content:flex-end; max-width:88%; margin-left:auto; margin-bottom:6px }
.asked-shots img { width:96px; height:96px; object-fit:cover; border-radius:10px; border:1px solid var(--ec-border) }
.meta { text-align:right; margin-top:4px; color:var(--muted); font-size:10px }
.by { margin:16px 0 8px; font-weight:600; font-size:13px }
.by span,.tools,.tip { font-size:11px; color:var(--muted); font-weight:400 }
.answer { margin-left:10px; padding-left:16px; border-left:1px solid var(--line) }
.tools { gap:2px; margin-top:10px; border-top:1px dashed var(--line); padding-top:3px }
.tools svg { width:15px }
.action { background:var(--soft); padding:14px; margin:12px 0; border-radius:13px }
.action pre { max-height:220px; overflow:auto; white-space:pre-wrap; font-size:12px }
.action .ui-btn + .ui-btn { margin-left:8px }
footer { padding:8px 12px 10px; position:relative }
.unread.ui-btn { position:absolute; right:16px; bottom:100%; box-shadow:var(--shadow); background:var(--paper) }
.composer { border:1px solid var(--edge); padding:8px; border-radius:15px; font-size:12px }
.composer:focus-within,.composer:has([aria-expanded=true]) { border-color:var(--focus); box-shadow:0 0 0 3px var(--tint) }
.composer-menu { position:absolute; bottom:calc(100% - 3px); left:12px; right:12px; max-height:245px; overflow:auto; background:var(--paper); border:1px solid var(--line); box-shadow:var(--shadow); padding:12px; border-radius:14px; font-size:13px; z-index:1 }
.folder.ui-btn { min-width:0; padding:3px; max-width:38%; color:var(--ec-success) }
.folder svg { width:14px; height:14px }
.vision.ui-btn { min-width:0; padding:3px; color:var(--ec-fg-muted); gap:4px; font-size:11px }
.vision svg { width:14px; height:14px }
.shots { flex-wrap:wrap; gap:6px; padding:2px 2px 6px }
.shots figure { position:relative; margin:0; width:56px; height:56px; border-radius:9px; overflow:hidden; border:1px solid var(--ec-border) }
.shots img { width:100%; height:100%; object-fit:cover; display:block }
.shots .rm { position:absolute; top:1px; right:1px; width:16px; height:16px; border-radius:50%; display:grid; place-items:center; background:var(--ec-overlay); color:#fff }
.shots .rm svg { width:10px; height:10px; stroke-width:2.6 }
.controls,.attachments { gap:4px }
.controls small,.tools small { font:10px ui-monospace,monospace; white-space:nowrap }
.high { color:var(--ec-attention) }
.submit.ui-btn { border-radius:50%; width:28px; height:28px; min-height:0; padding:0; flex:none }
.stop.ui-btn { color:var(--ec-danger); border-color:currentColor }
.stop svg { width:12px; height:12px }
.tip { text-align:center; margin-top:7px; font-size:10px }
@container (width < 380px) { .controls small { display:none } .attachments { gap:2px } }
</style>
