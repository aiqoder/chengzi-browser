<script setup lang="ts">
import { canAssist, droppedAddress } from '../../../shared/addresses'
import { computed, nextTick, onUnmounted, ref, shallowRef, watch } from 'vue'
import {
  ArrowDown, ArrowUp, CalendarClock, ChevronDown, Copy, ExternalLink, FileText, FolderOpen, FolderSearch, Globe2, History, ImagePlus, LoaderCircle,
  ListOrdered, MessageCircle, MousePointer2, Newspaper, NotebookPen, RefreshCw, ScanText,
  Pencil, Plus, Trash2, SquareDashedMousePointer, Settings2, Sparkles, Square, X
} from 'lucide-vue-next'
import { applyEvent, turnPrompt } from '../../../shared/turn'
import { isLocalProject, MAX_SELECTED_ELEMENTS, type SelectedElement, type ElementSelection } from '../../../shared/element-selection'
import type { Chat, ChatRequest, ImageAttachment, ScheduledTask, Turn, TurnActivity } from '../../../shared/types'
import { act, active, api, chatBadge, cleanError, copy, engine, engines, manage, markCompleted, mod, model, navigate, panel, saved, searchURL, state, taskBadge, toast } from '@/stores/browser'
import { extensions } from '@/stores/extensions'
import { addNote } from '@/stores/notes'
import { canSteer, createChatQueue, type Outgoing } from '@/lib/chatQueue'
import { chats, conversationsReady, defaults, forget, persist, service } from '@/stores/conversations'
import { IMAGE_TYPES, MAX_IMAGES, imageURL, toAttachment, toThumbnail } from '@/lib/image'
import AgentStatus from './AgentStatus.vue'
import ChatHistory from './ChatHistory.vue'
import SchedulePanel from './SchedulePanel.vue'
import BackgroundTasks from './composer/BackgroundTasks.vue'
import EditorCm from './composer/EditorCm.vue'
import ModelPicker from './composer/ModelPicker.vue'
import UiButton from './ui/UiButton.vue'
import ChatPlan from './ChatPlan.vue'
import TurnProgress from './TurnProgress.vue'
import TurnTimeline from './TurnTimeline.vue'
import AnswerBody from './AnswerBody.vue'

const props = defineProps<{ picking: boolean; ready: boolean }>()
const emit = defineEmits<{ dragStart: [event: PointerEvent]; find: [text: string]; addRegion: [selection: ElementSelection] }>()
const tools = computed(() => model.value?.provider === 'openai' || model.value?.provider === 'anthropic')
const inFlight = new Map<string, { turn: Turn; owner: Chat; pauseQueue: boolean }>()
const list = computed(() => chats.value.slice().sort((a,b) => b.updated - a.updated))
const root = ref<HTMLElement>()
const current = ref('')
const lastChat = saved('lastChatId', '')
watch(current, id => { if (id) lastChat.value = id })
// 标签绑定只在本次浏览器会话内有效，不随历史对话写盘。
const targets = ref(new Map<string, string>())
// 仅供原提问重发，不把定位资料写入历史，也不影响下一条草稿。
const turnSelections = new WeakMap<Turn, ElementSelection>()
const block = shallowRef<ElementSelection>()
const showSource = computed(() => tools.value && block.value && isLocalProject(block.value.url))
function sourcePath(url: string) { return decodeURIComponent(new URL(url).pathname) }
function blockLabel(selection: SelectedElement) {
  return selection.selector.split(' > ').at(-1)
}
const targetId = computed(() => block.value?.tabId ?? targets.value.get(current.value))
function pageFor(id?: string) {
  return id ? state.value.tabs.find(tab => tab.id === id) : active.value
}
const page = computed(() => pageFor(targetId.value))
function checkTarget(id: string | undefined, selection?: ElementSelection) {
  if (!id) return ''
  const tab = pageFor(id)
  if (!tab) return '目标标签已关闭'
  if (tab.error || !canAssist(tab.url)) return '目标网页不可用'
  if (selection && (tab.url !== selection.url || tab.documentId !== selection.documentId)) return '页面已变化，请重新指定元素'
  if (selection && tab.loading) return '目标网页正在加载'
  return tab.locked && !running.value ? '目标网页正忙' : ''
}
const targetError = computed(() => checkTarget(targetId.value, block.value))
const chat = computed(() => list.value.find(c => c.id === current.value))
const latest = computed(() => chat.value?.turns.at(-1))
const editing = ref<Turn>()
const revision = ref('')
watch(current, () => { editing.value = undefined })
function editTurn(turn: Turn) {
  editing.value = turn
  revision.value = turnPrompt(turn)
}
function deletePair(turn: Turn) {
  const owner = chat.value
  if (!owner || running.value || !owner.turns.includes(turn)) return
  if (owner.turns.length === 1) return remove(owner, true)
  if (!window.confirm('删除这条提问及对应的 AI 回复？')) return
  if (editing.value === turn) editing.value = undefined
  expanded.value.delete(turn.id)
  owner.turns.splice(owner.turns.indexOf(turn), 1)
  owner.updated = Date.now()
  persist(owner, true)
}
const pending = ref(new Set<string>())
const progress = ref<Record<string, TurnActivity>>({})
const running = computed(() => chat.value?.turns.find(t => pending.value.has(t.id)))
const queue = createChatQueue()
const waiting = computed(() => queue.list(current.value))
const queuing = computed(() => !!running.value || waiting.value.length > 0)
const taskTab = computed(() => {
  const id = running.value?.id
  return id ? state.value.tabs.find(t => t.activity?.runId === id) : undefined
})
const handoff = computed(() => {
  const group = state.value.groups.find(g => g.ai && g.id === current.value)
  if (!group?.handoffTabId || running.value) return
  return state.value.tabs.find(t => t.id === group.handoffTabId && !t.locked)
})
const input = ref<InstanceType<typeof EditorCm>>()
const flow = ref<HTMLElement>()
const draft = ref('')
const menu = ref<'history' | 'workspace' | 'model' | ''>('')
const skills = ref<{name: string; description: string}[]>([])
const selectedSkills = ref<string[]>([])
const shots = ref<ImageAttachment[]>([])
const vision = computed(() => !!model.value?.capabilities.vision)
const fileInput = ref<HTMLInputElement>()
const uploading = ref(false)
const recent = ref<Awaited<ReturnType<typeof api.recent>>>({ home: '', paths: [] })
const newOptions = () => ({ ...defaults(), workspace: recent.value.selected ?? null })
const fresh = ref(newOptions())
// 面板先于模型服务挂载。仅在首次取得服务时替换占位默认值，保留已选目录和历史会话。
if (!model.value) watch(service, key => {
  if (key) Object.assign(fresh.value, defaults(), { workspace: fresh.value.workspace })
}, { once: true })
let selectionVersion = 0
const foldersReady = api.recent().then(folders => {
  if (recent.value.selected !== undefined) return
  recent.value = folders
  fresh.value.workspace = folders.selected ?? null
}).catch(error => toast(cleanError(error)))
const options = computed(() => chat.value?.settings ?? fresh.value)
const disabled = computed(() => props.picking || !model.value || !!targetError.value ||
  (!draft.value.trim() && (!!block.value || !shots.value.length)) || uploading.value)
const textOnly = computed(() => !shots.value.length && !selectedSkills.value.length && !block.value)
const expanded = ref(new Set<string>())
const unread = ref(false)
const positions = new Map<string, number>()
let pinned = true
const canFold = (text: string) => text.length > 160 || text.split('\n').length > 6
const time = (stamp: number) => stamp ? new Date(stamp).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}) : ''
const shorten = (path: string) => recent.value.home && (path === recent.value.home || path.startsWith(recent.value.home + '/') || path.startsWith(recent.value.home + '\\'))
  ? '~' + path.slice(recent.value.home.length) : path
const usage = computed(() => (chat.value?.turns.at(-1)?.tokens ?? 0) + draft.value.length)
const usagePercent = computed(() => Math.min(100, Math.round(usage.value / options.value.contextWindow * 100)))
/** 未显式选目录时的默认工作目录：下载/日期/会话id。新会话还没有 id，先给目录样式。 */
const defaultWorkspace = computed(() => shorten(`~/.chengzi-browser/downloads/${new Date().toISOString().slice(0, 10)}/${chat.value?.id ?? '<会话id>'}`))
const names = { open: '打开网址', search: '联网搜索', find: '页内查找' }

function focus() {
  nextTick(() => {
    if (!panel.value) return
    if (panel.value === 'chat' && input.value) input.value.focus()
    else root.value?.focus({ preventScroll: true })
  })
}
function closeMenu(event: KeyboardEvent) {
  if (!menu.value) return
  event.stopPropagation()
  menu.value = ''
}
function toggleHistory() {
  menu.value = menu.value === 'history' ? '' : 'history'
  if (!menu.value) focus()
}
const draftPluginId = ref<string>()
const pluginId = computed(() => chat.value ? chat.value.pluginId : draftPluginId.value)
const pluginName = computed(() => extensions.value.find(item => item.id === pluginId.value)?.name)
function composeDraft(prompt: string, pluginId?: string) {
  if ((draft.value || shots.value.length || block.value) && !window.confirm('聊天里还有未发送的内容，清空并开始新对话吗？')) return
  panel.value = 'chat'
  newChat()
  draftPluginId.value = pluginId
  draft.value = prompt
}
function composePlugin(id?: string) {
  if (id) composeDraft(`请修改橙子浏览器插件（ID ${id}），`, id)
  else composeDraft('请为橙子浏览器创建一个插件，适用网站是')
}
function composeTask(task?: ScheduledTask) {
  composeDraft(task ? `请修改定时任务「${task.title}」（ID ${task.id}），` : '请创建一个定时任务，')
}
async function refreshOptions() {
  const key = service.value
  try {
    const items = await api.skills()
    if (key !== service.value) return
    skills.value = items
  } catch (error) { toast(cleanError(error)) }
}
const viewTabs = ref<HTMLElement>()
function switchTab(event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const next = event.key === 'Home' ? 'chat' : event.key === 'End' ? 'tasks'
    : panel.value === 'chat' ? 'tasks' : 'chat'
  panel.value = next
  document.getElementById('tab-' + next)?.focus()
}
const chatting = computed(() => panel.value === 'chat')
// 收起过程中继续显示最后一个视图，避免聊天内容先消失。
const displayedPanel = computed<string>(previous => panel.value || previous || 'chat')
// 技能列表由主进程同步扫描磁盘，等原生视图完成展开和定位后再刷新。
watch([service, () => props.ready && chatting.value], ([, ready]) => {
  if (ready && model.value) void refreshOptions()
}, { immediate: true, flush: 'post' })
watch(options, (value, old) => {
  if (value === old && chat.value) persist(chat.value, true)
}, { deep: true })
async function workspace(path?: string | null) {
  if (running.value || !tools.value) return
  const target = options.value
  menu.value = ''
  try {
    const selected = await api.workspace(path)
    if (target !== options.value || running.value || (!selected && path !== null)) return
    selectionVersion++
    target.workspace = selected
    recent.value.selected = selected
    if (selected) recent.value.paths = [selected, ...recent.value.paths.filter(item => item !== selected)].slice(0, 5)
  } catch (error) { toast(cleanError(error)) }
}
async function openFolder() {
  menu.value = ''
  const target = options.value
  const opened = await api.openFolder(target.workspace, target.workspace ? undefined : chat.value?.id)
    .catch(() => false)
  if (!opened) toast(target.workspace ? '无法打开本地文件夹，目录可能已移动或受访问策略限制' : '无法打开默认工作目录')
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
  const path = api.droppedPath(file)
  if (droppedAddress(path)) return
  e.preventDefault()
  e.stopPropagation()
  if (path) void workspace(path)
}

async function attach(files: File[]) {
  menu.value = ''
  if (!files.length || uploading.value) return
  if (!vision.value) return toast('当前模型不支持图片输入，请在模型设置中确认或更换模型')
  const room = MAX_IMAGES - shots.value.length
  if (room <= 0) return toast(`每条消息最多 ${MAX_IMAGES} 张图片`)
  uploading.value = true
  const target = shots.value
  try {
    const picked = await Promise.all(files.slice(0, room).map(toAttachment))
    if (shots.value !== target) return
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
  if (chat.value && flow.value?.clientHeight) positions.set(chat.value.id, flow.value.scrollTop)
}
function restore() {
  const top = positions.get(current.value)
  unread.value = false
  nextTick(() => {
    if (panel.value !== 'chat' || !flow.value) return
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
  draftPluginId.value = undefined
  selectionVersion++
  remember()
  block.value = undefined
  targets.value.delete('')
  fresh.value = newOptions()
  selectedSkills.value = []
  shots.value = []
  unread.value = false
  current.value = ''
  draft.value = ''
  menu.value = ''
  if (panel.value === 'chat') focus()
}
function targetPage(id: string, selection?: ElementSelection) {
  if (running.value) {
    // 不打断原任务，保留用户刚输入的内容。
    remember()
    current.value = ''
    draftPluginId.value = undefined
    fresh.value = newOptions()
    unread.value = false
  }
  block.value = selection
  if (!selection) targets.value.set(current.value, id)
  launch()
}
function selectElements(selection: ElementSelection, previous?: ElementSelection) {
  if (!previous) return targetPage(selection.tabId, selection)
  if (block.value !== previous || targetError.value || selection.tabId !== previous.tabId ||
      selection.documentId !== previous.documentId || selection.url !== previous.url) return
  block.value = { ...previous, regions: [...previous.regions, ...selection.regions] }
  focus()
}
function removeRegion(number: number) {
  if (!block.value) return
  // 保留其他编号，避免改变草稿中“区域 2”的含义。
  const regions = block.value.regions.filter(region => region.number !== number)
  block.value = regions.length ? { ...block.value, regions } : undefined
  focus()
}
function launch(question = '') {
  menu.value = ''
  panel.value = 'chat'
  if (question) {
    newChat()
    if (model.value) void send(question)
    else draft.value = question
  }
  focus()
}
function resume(id: string) {
  const selected = list.value.find(item => item.id === id)
  if (!selected) return
  openChat(selected)
}
defineExpose({ composePlugin, launch, resume, targetPage, selectElements })
// 启动时模型、目录和历史异步载入。用户已开始新对话或指定目标时，不能抢走焦点。
let firstOpen = true
async function resumeLast() {
  const version = selectionVersion
  await Promise.all([conversationsReady, foldersReady])
  if (!chatting.value || current.value || version !== selectionVersion || draft.value || shots.value.length ||
      block.value || targetId.value || selectedSkills.value.length || menu.value) return
  const ordinary = list.value.filter(c => c.turns.length && (!c.schedule || c.turns.length > 1))
  const selected = ordinary.find(c => c.id === lastChat.value) ?? ordinary[0]
  if (!selected) return
  if (firstOpen && recent.value.selected !== undefined) selected.settings.workspace = recent.value.selected
  firstOpen = false
  openChat(selected)
}
watch(panel, (view, previous) => {
  menu.value = ''
  if (previous === 'chat') remember()
  if (view === 'chat') {
    if (!previous && !current.value) void resumeLast()
    restore()
  }
  if (view && !viewTabs.value?.contains(document.activeElement)) focus()
})
function scroll(force = true) {
  if (panel.value !== 'chat') return
  if (!force && !pinned) { unread.value = true; return }
  pinned = true
  unread.value = false
  nextTick(() => { if (flow.value) flow.value.scrollTop = flow.value.scrollHeight })
}
function openChat(c: Chat) {
  if (c.id !== current.value && (draft.value || shots.value.length || block.value) && !window.confirm('切换对话会清空未发送的内容，继续吗？')) return
  panel.value = 'chat'
  menu.value = ''
  if (c.id === current.value) return focus()
  remember()
  draftPluginId.value = undefined
  current.value = c.id
  block.value = undefined
  draft.value = ''
  selectedSkills.value = []
  shots.value = []
  restore()
  focus()
}
function remove(c: Chat, lastPair = false) {
  const message = c.schedule ? '删除对话及对应的任务执行结果？' : lastPair
    ? '删除最后一轮问答并结束此会话的后台任务？' : '删除这条对话？'
  if (!window.confirm(message)) return
  discardChats(new Set([c.id]), lastPair)
  void api.deleteSession(c.id).catch(error => toast(cleanError(error)))
}
onUnmounted(api.onSchedulesChanged(({ removed }) => {
  if (removed) discardChats(new Set(removed), true)
}))
function discardChats(ids: Set<string>, keepDraft: boolean) {
  for (const c of chats.value) {
    if (!ids.has(c.id)) continue
    queue.clear(c.id)
    c.turns.forEach(t => { if (pending.value.has(t.id)) api.stop(t.id) })
    targets.value.delete(c.id)
    positions.delete(c.id)
  }
  forget(ids)
  if (!ids.has(current.value)) return
  const unsent = { text: draft.value, images: shots.value, skills: selectedSkills.value, selection: block.value }
  newChat()
  if (keepDraft) {
    draft.value = unsent.text
    shots.value = unsent.images
    selectedSkills.value = unsent.skills
    block.value = unsent.selection
  }
}
async function execute(turn: Turn) {
  const action = turn.action
  if (!action) return
  if (action.type === 'find') {
    if (targetId.value && !await act({ type: 'switch', id: targetId.value })) return
    emit('find', action.value)
  } else navigate(action.type === 'search' ? searchURL(action.value) : action.value, true, false)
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
  addNote(text)
  toast('已保存到笔记')
}
function stop(turn: Turn) {
  const flight = inFlight.get(turn.id)
  if (!flight) return
  flight.pauseQueue = true
  progress.value[turn.id] = { phase: 'stopping', updated: Date.now() }
  api.stop(turn.id)
}
function finish(turn: Turn, owner: Chat) {
  const flight = inFlight.get(turn.id)
  if (!flight) return
  pending.value.delete(turn.id)
  delete progress.value[turn.id]
  inFlight.delete(turn.id)
  if (!chats.value.includes(owner)) return
  const missedEdit = turn.editLabel && queue.list(owner.id).some(item => item.steering)
  queue.finish(owner.id)
  if (!flight.pauseQueue && !turn.error && !missedEdit && dispatchNext(owner)) return
  markCompleted('chat')
  if (chat.value === owner && panel.value !== 'chat' && pinned) positions.delete(owner.id)
}
const unsubscribe = api.onChat(event => {
  const flight = inFlight.get(event.id)
  if (!flight) return
  const { turn, owner } = flight
  const live = progress.value[event.id]
  if (event.type === 'status') {
    // 活动信号只更新当前请求，不写会话、不触发滚动或未读提醒。
    if (live?.phase !== 'stopping') {
      progress.value[event.id] = { phase: event.value, updated: Date.now(), thinkingChars: event.thinkingChars }
    }
    return
  }
  if (live && (event.type === 'text' || event.type === 'timeline' || event.type === 'plan')) live.updated = Date.now()
  applyEvent(turn, event)
  if (event.type === 'steering') queue.remove(owner.id, event.messageId)
  owner.updated = Date.now()
  persist(owner, event.type === 'end')
  if (event.type === 'end') finish(turn, owner)
  if (chat.value === owner) scroll(false)
})
onUnmounted(unsubscribe)
function toggleStep(turn: Turn, id: string) {
  const step = turn.steps.find(s => s.id === id)
  if (!step || !chat.value) return
  step.expanded = !step.expanded
  persist(chat.value)
}
function collapse(turn: Turn, value: boolean) {
  turn.collapsed = value
  if (chat.value) persist(chat.value)
}

function answerParts(turn: Turn) {
  const parts: { text: string; prompt?: string }[] = []
  let start = 0
  for (const { prompt, offset } of turn.steering ?? []) {
    parts.push({ text: turn.text.slice(start, offset), prompt })
    start = offset
  }
  parts.push({ text: turn.text.slice(start) })
  return parts
}

function dispatchNext(owner: Chat) {
  const next = queue.list(owner.id)[0]
  if (!next || owner.turns.some(t => pending.value.has(t.id))) return false
  queue.remove(owner.id, next.id)
  void dispatch(owner, next)
  return true
}

function steer(message: Outgoing) {
  const turn = running.value
  if (!turn || message.sessionId !== current.value || !canSteer(message)) return
  queue.promote(message)
  void api.steer(turn.id, message.id, message.prompt).catch(error => {
    if (inFlight.has(turn.id)) toast(cleanError(error) + '，消息将优先排队')
  })
}

async function send(value = draft.value, mode: 'send' | 'steer' | 'retry' | 'revise' = 'send', retry?: Turn) {
  const revise = mode === 'revise'
  if (props.picking) return toast('请先完成选区或按 Esc 退出')
  if (uploading.value || (retry && running.value)) return
  if (mode === 'steer' && running.value && !textOnly.value) return toast('插话仅支持纯文字，图片或技能请用排队发送')
  if (!revise && retry && (retry.editLabel || block.value)) {
    if (!draft.value) draft.value = turnPrompt(retry)
    focus()
    return toast(block.value ? '请核对指定元素和提问后发送' : '请重新指定元素后发送')
  }
  const text = value.trim()
  const selection = block.value ?? (revise && retry ? turnSelections.get(retry) : undefined)
  if (revise && retry?.editLabel && !selection) return toast('原选区已失效，请重新指定元素')
  if (selection && !text) return toast('请输入问题或操作要求')
  const images = (retry ? retry.images : shots.value)?.map(image => ({ ...image }))
  const hasImages = !!images?.length
  // 只发图片也允许；此时给模型一句默认指令。
  const prompt = text || (hasImages ? '请看图片。' : '')
  if (!prompt) return
  const targetTabId = selection?.tabId ?? targetId.value
  const error = checkTarget(targetTabId, selection)
  if (error) return toast(selection ? error : error + '，请重新选择或移除目标')
  if (!model.value) return toast('请先选择或配置模型')
  if (hasImages && !vision.value) return toast('当前模型不支持图片输入，请在模型设置中确认或更换模型')
  if (prompt.length > 12000) return toast('每条消息最多 12000 字符')
  if (!chat.value) {
    const target = fresh.value
    await foldersReady
    if (chat.value || fresh.value !== target || block.value !== selection || targetId.value !== targetTabId) return
    const id = crypto.randomUUID()
    chats.value.unshift({ id, pluginId: draftPluginId.value, service: service.value, name: model.value.model,
      turns: [], settings: { ...fresh.value }, updated: Date.now() })
    const pinnedTab = targets.value.get('')
    if (pinnedTab) {
      targets.value.set(id, pinnedTab)
      targets.value.delete('')
    }
    draftPluginId.value = undefined
    current.value = id
  }
  menu.value = ''
  const c = chat.value!
  if (revise && retry) {
    const index = c.turns.indexOf(retry)
    if (index < 0 || editing.value !== retry) return
    if (index < c.turns.length - 1 &&
        !window.confirm('重新发送将替换这轮问答并移除后续对话，继续吗？')) return
    c.turns.splice(index)
  }
  const message: Outgoing = {
    ...c.settings, pluginId: c.pluginId, id: crypto.randomUUID(), sessionId: c.id, service: service.value, prompt, images,
    targetTabId, selectedElements: selection, skills: [...(retry?.skills ?? selectedSkills.value)],
    engine: engines[engine.value]
  }
  editing.value = undefined
  block.value = undefined
  if (!retry) {
    draft.value = ''
    selectedSkills.value = []
    shots.value = []
  }
  if (!retry && queuing.value) {
    if (!targetTabId) message.initialTabId = active.value?.id
    if (mode === 'steer' && running.value) steer(message)
    else queue.enqueue(message)
    focus()
    return
  }
  void dispatch(c, message, retry)
  scroll()
}

async function dispatch(c: Chat, message: Outgoing, retry?: Turn) {
  const { id, prompt, images, selectedElements: selection, skills } = message
  const completed = c.turns.filter(t => !t.error && t.text && t !== retry)
  const history: ChatRequest['history'] = completed.slice(-6)
    .flatMap(t => [{ role: 'user' as const, content: turnPrompt(t).slice(0, 6000) },
      { role: 'assistant' as const, content: t.text.slice(0, 6000) }])
  c.updated = Date.now()
  const editLabel = selection && (selection.regions.length === 1
    ? blockLabel(selection.regions[0])
    : '区域 ' + selection.regions.map(region => region.number).join('、'))
  c.turns.push({ id, prompt, text: '', steps: [], editLabel, skills, started: Date.now() })
  const turn = c.turns.at(-1)!
  if (selection) turnSelections.set(turn, selection)
  // 暂停时重试某一轮不应顺带恢复整个队列。
  inFlight.set(id, { turn, owner: c, pauseQueue: !!retry && queue.list(c.id).length > 0 })
  persist(c, true)
  pending.value.add(id)
  // 缩略图不阻塞发送，避免异步压图期间重复出队或覆盖下一条草稿。
  if (images?.length) {
    void Promise.all(images.map(image => toThumbnail(image))).then(thumbnails => {
      turn.images = thumbnails
      persist(c, true)
    })
  }
  if (chat.value === c) scroll(false)
  try {
    await api.ask({ ...message, history, skippedMessages: Math.max(0, completed.length - 6) * 2 })
  } catch (error) {
    if (!inFlight.has(id)) return
    turn.error = cleanError(error)
    applyEvent(turn, { id, type: 'end' })
    persist(c, true)
    finish(turn, c)
  }
}
</script>

<template>
  <aside ref="root" class="ai-panel" :class="{ chatting: displayedPanel === 'chat' }" tabindex="-1" aria-label="橙子 AI" @keydown.esc="closeMenu">
    <header @pointerdown="!($event.target as Element).closest('button') && emit('dragStart', $event)">
      <div class="row view-bar">
        <nav ref="viewTabs" class="row" role="tablist" aria-label="助手视图" @keydown="switchTab">
          <button id="tab-chat" class="row" role="tab" aria-controls="view-chat" :aria-selected="displayedPanel === 'chat'"
            :tabindex="displayedPanel === 'chat' ? 0 : -1" @click="menu = ''; panel = 'chat'">
            <MessageCircle />对话<i v-if="chatBadge" class="badge" role="status" aria-label="有新回复" />
          </button>
          <button id="tab-tasks" class="row" role="tab" aria-controls="view-tasks" :aria-selected="displayedPanel === 'tasks'"
            :tabindex="displayedPanel === 'tasks' ? 0 : -1" @click="panel = 'tasks'">
            <CalendarClock />定时任务<i v-if="taskBadge" class="badge" role="status" aria-label="有新执行结果" />
          </button>
        </nav>
        <span class="spacer grip" title="拖动移动面板" />
        <button class="ico" title="收起助手" @click="panel = ''"><X /></button>
      </div>
      <div v-if="displayedPanel === 'chat'" class="row chat-bar">
        <button class="row title" :aria-expanded="menu === 'history'" @click="toggleHistory"
          :title="chat?.turns[0]?.prompt || '历史对话'">
          <span class="clip">{{ chat?.schedule?.title || chat?.turns[0]?.prompt || '新对话' }}</span><ChevronDown />
        </button>
        <span class="spacer" />
        <button class="ico" title="新对话" @click="newChat"><Plus /></button>
        <button class="ico" title="历史对话" :aria-expanded="menu === 'history'" @click="toggleHistory"><History /></button>
      </div>
    </header>
    <ChatHistory v-if="menu === 'history'" class="history-list" :list="list" :current="current" :pending="pending"
      @select="openChat" @close="toggleHistory" @remove="remove" />
    <div v-show="displayedPanel === 'chat'" id="view-chat" class="chat-view" role="tabpanel" aria-labelledby="tab-chat" :inert="menu === 'history'">
    <div ref="flow" class="flow" @click="menu = ''" @scroll="onScroll">
      <div v-if="!chat" class="intro">
        <h2>{{ !model ? '模型设置' : pluginId ? '修改插件' : block ? '指定元素' : page?.url ? '当前网页' : '开始新对话' }}</h2>
        <template v-if="!model">
          <p>请先在下方选择模型，或在设置中添加模型服务。</p>
          <button class="suggest" @click="manage('settings', 'model')"><Settings2 />配置模型服务</button>
        </template>
        <template v-else-if="pluginId">
          <p>描述要修改的功能。发送后，当前模型可读取该插件的代码并直接保存修改。保存后插件会自动信任并启用。</p>
        </template>
        <template v-else-if="targetError">
          <p>{{ targetError }}，请重新选择或移除目标。</p>
        </template>
        <template v-else-if="block">
          <p v-if="block.regions.length > 1">可以按编号提问，例如「区域 {{ block.regions[0].number }} 和区域 {{ block.regions[1].number }} 的样式有什么区别？」</p>
          <p v-else>可以询问这个元素的内容、样式或行为，也可以告诉我需要执行的操作。</p>
        </template>
        <template v-else-if="page?.url && !page.error && !page.locked">
          <div v-if="!targetId" class="row page-context"><span class="clip">{{ page.title }}</span></div>
          <button class="suggest" @click.stop="send('请总结当前网页的要点，用简短的列表回答。')"><FileText />总结当前网页</button>
          <button class="suggest" @click.stop="send('请概括选中文字的要点。')"><ScanText />概括选中文字</button>
          <button class="suggest" @click.stop="send('查看当前网页有哪些可操作的控件，按用途简要列出，不要点击。')"><MousePointer2 />查看可操作的控件</button>
        </template>
        <template v-else>
          <button class="suggest" @click.stop="send('查询今天有哪些热点新闻')"><Newspaper />今天有哪些热点新闻？</button>
          <button class="suggest" @click.stop="draft = '打开 '; focus()"><MousePointer2 />打开网页并执行任务…</button>
          <button class="suggest" @click.stop="draft = '搜索 '; focus()"><Sparkles />帮我搜索…</button>
        </template>
      </div>
      <article v-for="turn in chat?.turns" :key="turn.id">
        <div class="prompt-group">
          <div v-if="turn.editLabel" class="meta clip">指定元素 · {{ turn.editLabel }}</div>
          <div v-if="turn.images?.length" class="asked-shots">
            <img v-for="(image, index) in turn.images" :key="index" :src="imageURL(image)" alt="随消息发送的图片" />
          </div>
          <div v-if="editing === turn" class="revision">
            <textarea v-model="revision" class="field" rows="4" maxlength="12000" aria-label="编辑提问" @keydown.esc.stop="editing = undefined" />
            <div class="row">
              <span class="spacer" />
              <UiButton size="small" @click="editing = undefined">取消</UiButton>
              <UiButton type="primary" size="small" :disabled="!revision.trim() || !!running" @click="send(revision, 'revise', turn)">重新发送</UiButton>
            </div>
          </div>
          <div v-else class="question" :class="{ folded: canFold(turn.prompt) && !expanded.has(turn.id) }">{{ turn.prompt }}</div>
          <div class="row meta" :class="{ expandable: canFold(turn.prompt) }">
            <button class="ico" title="复制提问" @click="copy(turnPrompt(turn))"><Copy /></button>
            <button v-if="!running && editing !== turn" class="ico" title="编辑并重新发送" @click="editTurn(turn)"><Pencil /></button>
            <button v-if="!running" class="ico" title="删除这轮问答" @click="deletePair(turn)"><Trash2 /></button>
            <UiButton v-if="canFold(turn.prompt)" size="tiny" quaternary
              @click="expanded.has(turn.id) ? expanded.delete(turn.id) : expanded.add(turn.id)">{{ expanded.has(turn.id) ? '收起' : '展开' }}</UiButton>
            <time>{{ time(turn.started) }}</time>
          </div>
        </div>
        <TurnTimeline :duration="turn.duration" :workspace="turn.workspace" :steps="turn.steps" :plan="turn.plan" :running="pending.has(turn.id)"
          :collapsed="turn.collapsed"
          @update:collapsed="collapse(turn, $event)"
          @toggle="toggleStep(turn, $event)" @retry="send(turnPrompt(turn), 'retry', turn)" />
        <ChatPlan v-if="turn !== latest && turn.plan?.length && turn.collapsed === false" :turn="turn" :running="false" />
        <div class="answer">
          <template v-for="(part, index) in answerParts(turn)" :key="index">
            <AnswerBody v-if="part.text" :workspace="turn.workspace" :text="part.text" :running="!part.prompt && pending.has(turn.id)" @click="clickLink" />
            <div v-if="part.prompt" class="question interjection"><small>插话</small>{{ part.prompt }}</div>
          </template>
          <div v-if="turn.error" class="failure">{{ turn.error }}</div>
          <div v-if="turn.action" class="action">
            <b>{{ names[turn.action.type] }}</b><p dir="ltr">{{ turn.action.value }}</p>
            <button class="primary" @click="execute(turn)">确认执行</button>
            <button class="plain" @click="turn.action = undefined; chat && persist(chat, true)">取消</button>
          </div>
          <TurnProgress v-if="pending.has(turn.id) && !turn.error" :turn="turn" :activity="progress[turn.id]" />
          <div v-else-if="!pending.has(turn.id)" class="row tools">
            <button v-if="turn.text" class="ico" title="复制回答" @click="copy(turn.text)"><Copy /></button>
            <button v-if="!running" class="ico" title="删除这轮问答" @click="deletePair(turn)"><Trash2 /></button>
            <button v-if="turn.text" class="ico" title="保存笔记" @click="saveNote(turn.text)"><NotebookPen /></button>
            <button v-if="!running" class="ico" title="重新提问（按需读取当前网页）" @click="send(turnPrompt(turn), 'retry', turn)"><RefreshCw /></button>
            <span class="spacer" />
            <span v-if="turn.tokenRate" class="rate" :title="turn.estimatedRate ? '按流式文本估算' : '最近一次模型调用每秒输出的 token 数，含首字等待'">{{ turn.estimatedRate ? '≈' : '' }}{{ turn.tokenRate.toFixed(1) }} token/s</span>
            <span v-if="turn.outputLimit" class="rate" title="最后一次模型调用的输出用量与实际请求上限，可能包含思考。上下文不足时上限会降低">
              {{ turn.outputTokens == null ? '上限' : turn.outputTokens + ' /' }} {{ turn.outputLimit }} token
            </span>
          </div>
        </div>
      </article>
    </div>
    <BackgroundTasks v-if="chat" :key="chat.id" :session-id="chat.id" :visible="panel === 'chat'" />
    <ChatPlan class="floating-plan" v-if="latest?.plan?.length" :key="latest.id" :turn="latest" :running="!!running" />
    <section v-if="waiting.length" class="queue" aria-label="待发消息">
      <div class="row queue-head">
        <ListOrdered />
        <span role="status">{{ running ? '待发送' : '队列已暂停' }} · {{ waiting.length }}</span>
        <span class="spacer" />
        <button v-if="!running && chat" @click="dispatchNext(chat)">继续发送</button>
      </div>
      <ol>
        <li v-for="(item, index) in waiting" :key="item.id" class="row">
          <span class="number">{{ index + 1 }}</span>
          <span class="clip" :title="item.prompt">{{ item.prompt }}</span>
          <span v-if="item.images?.length" class="row count"><ImagePlus />{{ item.images.length }}</span>
          <span v-if="item.steering" class="steering"><LoaderCircle class="spin" />等待插话</span>
          <template v-else>
            <button v-if="running && canSteer(item)" title="转为当前任务的插话" @click="steer(item)">插话</button>
            <button class="ico" title="移出队列" :aria-label="'移出队列，第 ' + (index + 1) + ' 条'" @click="queue.remove(current, item.id)"><X /></button>
          </template>
        </li>
      </ol>
    </section>
    <footer @dragover.prevent @drop.capture="drop">
      <UiButton v-if="unread && !menu" class="unread" size="tiny" @click="scroll()"><ArrowDown />新内容</UiButton>
      <div v-if="menu === 'workspace'" class="composer-menu">
        <UiButton block @click="workspace()"><FolderSearch />选择工作目录…</UiButton>
        <UiButton v-for="path in recent.paths" :key="path" block quaternary size="small" :title="path"
          :class="{ active: options.workspace === path }" @click="workspace(path)">
          <span class="clip">{{ shorten(path) }}</span>
        </UiButton>
        <UiButton block quaternary size="small" :title="`默认工作目录：${defaultWorkspace}`"
          :class="{ active: !options.workspace }" @click="workspace(null)">
          <FolderOpen /><span class="clip">默认目录</span>
        </UiButton>
        <UiButton block quaternary size="small" :disabled="!options.workspace && !chat"
          :title="options.workspace || (chat ? `在文件管理器中打开 ${defaultWorkspace}` : '发送第一条消息后会创建默认目录')"
          @click="openFolder()">
          <ExternalLink /><span class="clip">打开本地文件夹</span>
        </UiButton>
      </div>
      <button v-if="taskTab" class="row watch-task" :title="taskTab.title" @click="act({ type: 'switch', id: taskTab.id })">
        <AgentStatus :activity="taskTab.activity" />
        <span class="clip muted">{{ taskTab.title }}</span>
        <span class="row watch-link">查看操作<MousePointer2 /></span>
      </button>
      <button v-else-if="handoff" class="row watch-task" :title="handoff.title" @click="act({ type: 'switch', id: handoff.id })">
        <Globe2 /><span class="clip muted">{{ handoff.title }}</span>
        <span class="row watch-link">接手页面<MousePointer2 /></span>
      </button>
      <div class="composer" @paste.capture="paste" @click.self="focus">
        <div v-if="pluginId" class="row target" :title="pluginId">
          <Pencil /><span class="clip">修改插件 · {{ pluginName || pluginId }}</span>
        </div>
        <template v-if="block">
          <div class="row region-actions">
            <SquareDashedMousePointer />
            <span class="clip" :class="{ invalid: targetError }">{{ targetError || '已选 ' + block.regions.length + ' 个区域' }}</span>
            <span class="spacer" />
            <button v-if="!targetError && block.regions.length < MAX_SELECTED_ELEMENTS" class="row add-region"
              :disabled="picking" :title="`添加同页区域，最多 ${MAX_SELECTED_ELEMENTS} 个。按住 Shift 可连续选择`" @click="emit('addRegion', block)">
              <Plus />添加区域
            </button>
            <button v-if="block.regions.length > 1" :disabled="picking" @click="block = undefined; focus()">清空选区</button>
          </div>
          <div class="regions">
            <div v-for="region in block.regions" :key="region.selectionId" class="row target"
              :title="[region.selector, region.source, region.text].filter(Boolean).join('\n')">
              <strong>区域 {{ region.number }}</strong>
              <span class="clip">{{ region.text || blockLabel(region) }}</span>
              <button class="ico" :disabled="picking" :title="'移除区域 ' + region.number" @click="removeRegion(region.number)"><X /></button>
            </div>
          </div>
        </template>
        <div v-else-if="targetId && taskTab?.id !== targetId" class="row target" :class="{ invalid: targetError }" :title="page?.url">
          <Globe2 /><span class="clip">{{ targetError || '操作网页 · ' + page?.title }}</span>
          <button v-if="!running" class="ico" title="移除指定网页" @click="targets.delete(current); focus()"><X /></button>
        </div>
        <div v-if="block && !targetError && showSource" class="edit-hint">
          <span v-if="block.url.startsWith('file:')">本地源码 · {{ sourcePath(block.url) }}</span>
          <button v-else class="row" @click="menu = menu === 'workspace' ? '' : 'workspace'">
            <FolderOpen />{{ options.workspace ? '源码目录 · ' + shorten(options.workspace) : '选择源码目录（可选）' }}<ChevronDown />
          </button>
        </div>
        <div v-if="shots.length" class="row shots">
          <figure v-for="(image, index) in shots" :key="index">
            <img :src="imageURL(image)" alt="待发送的图片" />
            <button type="button" class="rm" title="移除图片" @click="shots.splice(index, 1)"><X /></button>
          </figure>
        </div>
        <button v-if="tools && !showSource && options.workspace" class="row target" :title="options.workspace" :disabled="!!running"
          @click="menu = menu === 'workspace' ? '' : 'workspace'">
          <FolderOpen /><span class="clip">{{ shorten(options.workspace) }}</span><ChevronDown />
        </button>
        <EditorCm :key="current + service" ref="input" v-model="draft" :skills="model ? skills : []"
          @focus="menu = ''" @selected="selectedSkills = $event" @submit="send(draft, $event ? 'steer' : 'send')" />
        <div class="row controls" :class="{ queuing }">
          <ModelPicker :open="menu === 'model'" :disabled="!!running"
            v-model:thinking="options.thinking" v-model:context-window="options.contextWindow"
            v-model:max-output="options.maxOutput"
            @update:open="menu = $event ? 'model' : ''" />
          <span class="spacer" />
          <span v-if="model" class="context-meter" role="meter" aria-label="上下文占用估算"
            :aria-valuenow="usagePercent" :class="{ high: usagePercent >= 80 }"
            :style="{ '--used': usagePercent + '%' }"
            :title="`上下文占用约 ${usagePercent}% · ${usage.toLocaleString()} / ${options.contextWindow.toLocaleString()} token`" />
          <UiButton v-if="tools && !showSource" size="tiny" class="folder" aria-label="工作目录" quaternary :disabled="!!running"
            :title="options.workspace || `默认工作目录：${defaultWorkspace}`" @click="menu = menu === 'workspace' ? '' : 'workspace'">
            <FolderOpen />
          </UiButton>
          <UiButton size="tiny" quaternary class="vision" aria-label="添加图片" :loading="uploading"
            :disabled="!vision || shots.length >= MAX_IMAGES"
            :title="vision ? '添加图片（也可粘贴或拖入）' : '当前模型不支持图片输入'"
            @click="pickFiles">
            <ImagePlus />
          </UiButton>
          <input ref="fileInput" type="file" :accept="IMAGE_TYPES.join(',')" multiple hidden @change="pickedFiles" />
          <template v-if="queuing">
            <UiButton v-if="running" size="small" class="queue-action" :disabled="disabled || !textOnly"
              :title="textOnly ? `在下一步补充当前任务（${mod}Enter）` : '插话仅支持纯文字，图片或技能请用排队发送'"
              @click="send(draft, 'steer')">插话</UiButton>
            <UiButton type="primary" size="small" class="queue-action" title="加入待发队列（Enter）" :disabled="disabled" @click="send()">排队</UiButton>
            <UiButton v-if="running" class="submit stop" title="停止当前任务并暂停队列" @click="stop(running)"><Square fill="currentColor" /></UiButton>
          </template>
          <UiButton v-else class="submit" type="primary" title="发送"
            :disabled="disabled" @click="send()"><ArrowUp /></UiButton>
        </div>
      </div>
    </footer>
    </div>
    <SchedulePanel id="view-tasks" role="tabpanel" aria-labelledby="tab-tasks" v-show="displayedPanel === 'tasks'"
      @compose="composeTask" @result="resume" />
  </aside>
</template>

<style scoped>
.ai-panel { --gutter:14px; --measure:840px; height:100%; display:grid; grid-template: auto minmax(0,1fr) / minmax(0,1fr); min-width:0; outline:none; overflow:hidden;
  background:var(--paper); border-radius:8px; container-type:inline-size }
.ai-panel.chatting {
  --paper:#141414; --chat-input:#191919; --ink:#f5f5f5; --chat-link:#8fbfff;
  --secondary:color-mix(in srgb,var(--ink) 76%,transparent);
  --muted:color-mix(in srgb,var(--ink) 60%,transparent);
  --line:color-mix(in srgb,var(--ink) 12%,transparent);
  --edge:color-mix(in srgb,var(--ink) 20%,transparent);
  --soft:color-mix(in srgb,var(--ink) 5%,transparent);
  --hover:color-mix(in srgb,var(--ink) 8%,transparent);
  --ec-canvas:var(--chat-input); --ec-canvas-subtle:var(--paper); --ec-canvas-inset:var(--soft);
  --ec-fg:var(--ink); --ec-fg-muted:var(--muted); --ec-border:var(--line);
  color:var(--ink); font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;
}
:global(html[data-theme="github-light"] .ai-panel.chatting) {
  --paper:#fcfcfc; --chat-input:white; --ink:#1c1c1c; --chat-link:#085ab2;
}
header { cursor:grab; touch-action:none; user-select:none }
.view-bar,.chat-bar { height:42px; padding:0 10px 0 14px; gap:4px; border-bottom:1px solid var(--line) }
.view-bar { padding-left:7px }
nav { flex:none; gap:4px }
nav button { position:relative; height:32px; padding:0 9px; gap:6px; border-radius:6px; color:var(--muted); font-size:14px }
nav button:hover { color:var(--ink); background:var(--hover) }
nav button[aria-selected=true] { color:var(--ink); font-weight:600 }
nav button[aria-selected=true]::after { content:''; position:absolute; inset:auto 9px -5px; height:2px; border-radius:2px; background:var(--accent) }
nav button[aria-selected=true] svg { color:var(--accent) }
header .ico { width:26px; height:26px; border-radius:5px }
header button[aria-expanded=true] { background:var(--hover); color:var(--ink) }
header svg { width:16px; height:16px; stroke-width:1.65 }
header .grip { min-width:36px; height:100%; display:grid; place-items:center }
header .grip::before { content:''; width:30px; height:4px; border-radius:4px; background:var(--edge) }
header .grip:hover::before { background:var(--muted) }
header .title { min-width:0 }
.title { font-size:16px; font-weight:590; line-height:24px; letter-spacing:-.32px; gap:5px; text-align:left }
.title svg { width:13px; color:var(--muted) }
.title:hover svg { color:var(--ink) }
.history-list { grid-area:2/1; z-index:2; background:var(--paper) }
.chat-view { grid-area:2/1; display:flex; flex-direction:column; min-width:0; min-height:0 }
.flow { flex:1; min-height:0; padding:8px var(--gutter) 0; overflow:auto; user-select:text; overflow-wrap:anywhere }
.flow:has(.intro) { display:flex; flex-direction:column }
.intro { width:100%; max-width:var(--measure); margin:auto auto 10px; font-size:13px }
.intro h2 { margin:0 6px 6px; font-size:12px; font-weight:500; color:var(--muted) }
.intro p,.action p { color:var(--secondary); line-height:1.6; margin:6px 6px 10px }
.page-context { font-size:13px; color:var(--secondary); margin:0 6px 6px }
.suggest { display:flex; align-items:center; text-align:left; width:100%; padding:7px 6px; gap:8px; color:var(--secondary); border-radius:6px }
.suggest:hover { background:var(--hover); color:var(--ink) }
.suggest svg { color:var(--muted); width:15px; height:15px }
article { max-width:var(--measure); margin:0 auto 20px }
.question { width:fit-content; max-width:94%; margin-left:auto; white-space:pre-wrap; padding:8px 12px;
  background:color-mix(in srgb,var(--accent) 10%,var(--chat-input)); border:1px solid var(--line);
  border-radius:10px; font-size:15px; line-height:24px; transition:border-color .15s }
.prompt-group:hover .question { border-color:var(--edge) }
.interjection { margin-block:14px }
.interjection small { color:var(--accent); margin-right:8px; font-weight:600 }
.folded { display:-webkit-box; -webkit-line-clamp:6; -webkit-box-orient:vertical; overflow:hidden }
.asked-shots { display:flex; flex-wrap:wrap; gap:6px; justify-content:flex-start; margin-bottom:6px }
.asked-shots img { width:96px; height:96px; object-fit:cover; border-radius:10px; border:1px solid var(--ec-border) }
.revision textarea { resize:vertical; width:100%; max-height:40vh; padding:10px; line-height:1.6; margin-bottom:6px }
.rate { margin-left:6px; white-space:nowrap; font-variant-numeric:tabular-nums }
.meta,.tools { color:var(--muted); font-size:11px; gap:2px; min-height:24px }
.meta { justify-content:flex-end; text-align:right; margin:1px 0 3px }
.meta time { padding:0 2px 0 6px }
.meta .ico,.tools .ico { width:24px; height:24px; border-radius:5px; color:inherit }
.meta svg,.tools svg { width:14px; height:14px }
.tools { margin:6px 0 0 -4px }
@media (hover:hover) {
  .prompt-group:not(:hover,:focus-within) .row.meta:not(.expandable),
  .prompt-group:not(:hover,:focus-within) .meta.expandable :is(.ico,time),
  article:not(:last-child,:hover,:focus-within) .tools { opacity:0 }
  .meta,.tools { transition:opacity .12s }
}
@container (width < 370px) { .tools .rate + .rate { display:none } }
.action { background:var(--soft); padding:14px; margin:12px 0; border-radius:13px }
.action pre { max-height:220px; overflow:auto; white-space:pre-wrap; font-size:12px }
.action .ui-btn + .ui-btn { margin-left:8px }
footer { width:100%; max-width:calc(var(--measure) + 2 * var(--gutter)); margin-inline:auto; padding:6px var(--gutter) 12px; position:relative }
.floating-plan,.queue { flex:none; width:min(calc(100% - 2 * var(--gutter)),var(--measure)); margin-inline:auto }
.queue { margin-top:6px; padding:5px 9px; font-size:12px; border-radius:8px; background:var(--soft) }
.queue-head,.queue .number,.queue .count { color:var(--muted); font-variant-numeric:tabular-nums }
.queue-head { min-height:24px; font-weight:550 }
.queue svg { width:14px; height:14px }
.queue ol { padding:0; margin:0; max-height:min(112px,16vh); overflow:auto; overscroll-behavior:contain }
.queue li { height:28px; gap:6px }
.queue li .clip { flex:1; user-select:text }
.queue .number { min-width:14px; text-align:center }
.queue .ico { width:22px; height:22px }
.queue button:not(.ico),.queue .steering { color:var(--accent); display:flex; align-items:center; gap:5px; font-size:12px }
.queue button:not(.ico):hover { text-decoration:underline }
.controls .queue-action.ui-btn { flex:none; min-height:24px; padding:0 6px; font-size:12px; border-radius:5px; color:var(--secondary); border-color:var(--line); background:var(--soft) }
.controls .queue-action.ui-btn:hover:not(:disabled) { background:var(--hover) }
.unread.ui-btn { position:absolute; right:16px; bottom:100%; box-shadow:var(--shadow); background:var(--paper) }
.watch-task { padding:6px 4px; border-radius:6px;
  width:100%; margin-bottom:8px; gap:12px; font-size:12px; text-align:left }
.watch-task:hover .watch-link { text-decoration:underline; text-underline-offset:3px }
.watch-task .agent-status { flex:none; max-width:65% }
.watch-link { flex:none; margin-left:auto; color:var(--accent); font-weight:550; gap:4px }
.watch-link svg { width:14px; height:14px }
@container (width < 450px) { .watch-task .muted { display:none } }
.composer { background:var(--chat-input); border:1px solid var(--edge); padding:8px 10px 6px; border-radius:10px;
  font-size:12px; box-shadow:0 1px 3px #00000008; transition:border-color .15s }
.target { width:fit-content; max-width:100%; margin-bottom:6px; padding:3px 5px 3px 9px; border-radius:5px;
  background:var(--soft); color:var(--secondary); min-height:22px }
.region-actions { margin:0 3px 5px; color:var(--secondary); min-height:24px }
.region-actions button { font-size:12px; flex:none }
.region-actions svg { width:14px; height:14px }
.region-actions .add-region { gap:3px; color:var(--accent) }
.region-actions button:hover { text-decoration:underline }
.regions { display:flex; flex-wrap:wrap; gap:5px; max-height:100px; overflow:auto }
.regions .target { margin:0 }
.regions strong { flex:none; font-weight:600 }
.target.invalid,.region-actions .invalid { color:var(--danger) }
.edit-hint { margin:4px 3px 7px; color:var(--secondary); overflow-wrap:anywhere }
.edit-hint button { text-align:left; color:var(--solid) }
.edit-hint svg { width:14px; height:14px }
.edit-hint button:hover { text-decoration:underline }
.target svg { width:14px; height:14px }
.target .ico { width:22px; height:22px; color:inherit }
.composer:focus-within,.composer:has([aria-expanded=true]) { border-color:color-mix(in srgb,var(--ink) 38%,transparent) }
.composer-menu { position:absolute; bottom:calc(100% - 3px); left:12px; right:12px; max-height:245px; overflow:auto; background:var(--paper); border:1px solid var(--line); box-shadow:var(--shadow); padding:5px; border-radius:8px; font-size:13px; z-index:1; display:flex; flex-direction:column; gap:2px }
.composer-menu .ui-btn.active { color:var(--accent); background:var(--tint) }
.composer-menu svg { width:14px; height:14px; flex:none }
.controls :is(.folder,.vision).ui-btn { flex:none; width:24px; height:24px; padding:0; color:var(--muted); border-radius:5px }
.controls :is(.folder,.vision) svg { width:15px; height:15px }
.shots { flex-wrap:wrap; gap:6px; padding:2px 2px 6px }
.shots figure { position:relative; margin:0; width:56px; height:56px; border-radius:9px; overflow:hidden; border:1px solid var(--ec-border) }
.shots img { width:100%; height:100%; object-fit:cover; display:block }
.shots .rm { position:absolute; top:1px; right:1px; width:16px; height:16px; border-radius:50%; display:grid; place-items:center; background:var(--ec-overlay); color:#fff }
.shots .rm svg { width:10px; height:10px; stroke-width:2.6 }
.controls { gap:3px; min-height:26px; margin-inline:-3px }
.context-meter { width:14px; height:14px; margin:0 5px; flex:none; color:var(--muted);
  background:conic-gradient(currentColor var(--used),var(--edge) 0); border-radius:50%;
  mask:radial-gradient(circle closest-side,transparent 68%,black 75%) }
.high { color:var(--ec-attention) }
.controls .submit.ui-btn { border-radius:50%; width:24px; height:24px; min-height:0; padding:0; flex:none;
  border:none; background:var(--ink); color:var(--chat-input); margin-left:3px }
.controls .submit.ui-btn:not(:disabled):hover { background:color-mix(in srgb,var(--ink) 85%,var(--paper)) }
.controls .submit:disabled { opacity:.26 }
.submit svg { width:16px; height:16px; stroke-width:2.25 }
.stop svg { width:10px; height:10px }
@container (width < 390px) {
  .controls.queuing { gap:1px }
  .queuing .context-meter:not(.high) { display:none }
  .controls .queue-action.ui-btn { padding-inline:4px }
}
</style>
