<script setup lang="ts">
import { canAssist, droppedAddress } from '../../../shared/addresses'
import { computed, nextTick, onUnmounted, ref, shallowRef, watch } from 'vue'
import {
  ArrowDown, ArrowUp, CalendarClock, ChevronDown, Copy, ExternalLink, FileText, FolderOpen, FolderSearch, Globe2, History, ImagePlus, LoaderCircle,
  ListOrdered, MessageCircle, MessageSquarePlus, MousePointer2, Newspaper, NotebookPen, PanelRightClose, RefreshCw, ScanText,
  Pencil, Plus, Trash2, SquareDashedMousePointer, Settings2, Sparkles, Square, X
} from 'lucide-vue-next'
import { applyEvent, turnPrompt } from '../../../shared/turn'
import { editMode, MAX_EDIT_REGIONS, type EditRegion, type EditSelection } from '../../../shared/local-edit'
import type { Chat, ChatRequest, ImageAttachment, ScheduledTask, Turn } from '../../../shared/types'
import { act, active, api, chatBadge, cleanError, copy, engine, engines, manage, markCompleted, mod, model, navigate, notes, panel, saved, searchURL, state, taskBadge, toast } from '@/stores/browser'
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
import TurnTimeline from './TurnTimeline.vue'
import AnswerBody from './AnswerBody.vue'
import orange from '@/assets/orange.svg'

const props = defineProps<{ picking: boolean }>()
const emit = defineEmits<{ find: [text: string]; addRegion: [selection: EditSelection] }>()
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
const turnSelections = new WeakMap<Turn, EditSelection>()
const block = shallowRef<EditSelection>()
const temporaryEdit = computed(() => block.value && editMode(block.value.url) === 'temporary')
function sourcePath(url: string) { return decodeURIComponent(new URL(url).pathname) }
function blockLabel(selection: EditRegion) {
  return selection.selector.split(' > ').at(-1)
}
const targetId = computed(() => block.value?.tabId ?? targets.value.get(current.value))
function pageFor(id?: string) {
  return id ? state.value.tabs.find(tab => tab.id === id) : active.value
}
const page = computed(() => pageFor(targetId.value))
function checkTarget(id: string | undefined, selection?: EditSelection) {
  if (!id) return ''
  const tab = pageFor(id)
  if (!tab) return '目标标签已关闭'
  if (tab.error || !canAssist(tab.url)) return '目标网页不可用'
  if (selection && (tab.url !== selection.url || tab.documentId !== selection.documentId)) return '页面已变化，请重新选择区块'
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
const readonly = computed(() => !!chat.value && (!model.value || chat.value.service !== service.value))
const pending = ref(new Set<string>())
const progress = ref<Record<string, string>>({})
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
let selectionVersion = 0
const foldersReady = api.recent().then(folders => {
  if (recent.value.selected !== undefined) return
  recent.value = folders
  fresh.value.workspace = folders.selected ?? null
}).catch(error => toast(cleanError(error)))
const options = computed(() => chat.value?.settings ?? fresh.value)
function checkEdit(selection?: EditSelection) {
  if (!selection || editMode(selection.url) === 'temporary') return ''
  if (!tools.value) return '请选择支持文件工具的 OpenAI 兼容或 Anthropic 模型'
  if (!selection.url.startsWith('file:') && !options.value.workspace) return '请选择该项目的源码目录'
  return ''
}
const editHint = computed(() => checkEdit(block.value))
const disabled = computed(() => props.picking || !model.value || !!targetError.value || !!editHint.value ||
  (!draft.value.trim() && (!!block.value || !shots.value.length)) || uploading.value)
const textOnly = computed(() => !shots.value.length && !selectedSkills.value.length && !block.value)
const expanded = ref(new Set<string>())
const unread = ref(false)
const positions = new Map<string, number>()
let pinned = true
const time = (stamp: number) => stamp ? new Date(stamp).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}) : ''
const shorten = (path: string) => recent.value.home && (path === recent.value.home || path.startsWith(recent.value.home + '/') || path.startsWith(recent.value.home + '\\'))
  ? '~' + path.slice(recent.value.home.length) : path
const usage = computed(() => (chat.value?.turns.at(-1)?.tokens ?? 0) + draft.value.length)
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
function composeTask(task?: ScheduledTask) {
  if ((draft.value || shots.value.length || block.value) && !window.confirm('聊天里还有未发送的内容，清空并开始新对话吗？')) return
  panel.value = 'chat'
  newChat()
  draft.value = task ? `请修改定时任务「${task.title}」（ID ${task.id}），` : '请创建一个定时任务，'
}
async function refreshOptions() {
  const key = service.value
  try {
    const items = await api.skills()
    if (key !== service.value) return
    skills.value = items
  } catch (error) { toast(cleanError(error)) }
}
const chatting = computed(() => panel.value === 'chat')
watch([service, chatting], () => { if (chatting.value && model.value) void refreshOptions() }, { immediate: true })
watch(options, (value, old) => {
  if (value === old && chat.value) persist(chat.value, true)
}, { deep: true })
async function workspace(path?: string | null) {
  if (running.value || !tools.value || readonly.value) return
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
  if (!files.length || uploading.value || readonly.value) return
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
function targetPage(id: string, selection?: EditSelection) {
  if (running.value || readonly.value) {
    // 不打断原任务，保留用户刚输入的内容。
    remember()
    current.value = ''
    fresh.value = newOptions()
    unread.value = false
  }
  block.value = selection
  if (!selection) targets.value.set(current.value, id)
  launch()
}
function editBlock(selection: EditSelection, previous?: EditSelection) {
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
defineExpose({ launch, resume, targetPage, editBlock })
watch(service, (_, previous) => {
  if (!previous) {
    if (!current.value) fresh.value = newOptions()
    return
  }
  const unsent = draft.value
  const selected = targets.value.get(current.value)
  const selection = block.value
  newChat()
  if (selected) targets.value.set('', selected)
  block.value = selection
  draft.value = unsent
})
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
  if (view) focus()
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
  queue.clear(c.id)
  c.turns.forEach(t => { if (pending.value.has(t.id)) api.stop(t.id) })
  forget(c)
  targets.value.delete(c.id)
  positions.delete(c.id)
  if (current.value !== c.id) return
  const unsent = { text: draft.value, images: shots.value, skills: selectedSkills.value, selection: block.value }
  newChat()
  if (lastPair) {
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
  notes.value.unshift({ text, time: Date.now() })
  toast('已保存到笔记')
}
function stop(turn: Turn) {
  const flight = inFlight.get(turn.id)
  if (!flight) return
  flight.pauseQueue = true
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
  applyEvent(turn, event)
  if (event.type === 'steering') queue.remove(owner.id, event.messageId)
  if (event.type === 'status') progress.value[event.id] = event.value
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
  if (!next || owner.service !== service.value || owner.turns.some(t => pending.value.has(t.id))) return false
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
    return toast(block.value ? '请核对区块和修改要求后发送' : '请在编辑模式重新选择区块后发送')
  }
  const text = value.trim()
  const selection = block.value ?? (revise && retry ? turnSelections.get(retry) : undefined)
  if (revise && retry?.editLabel && !selection) return toast('原选区已失效，请在编辑模式重新选择区块')
  if (selection && !text) return toast('请描述要修改的内容')
  const hint = checkEdit(selection)
  if (hint) return toast(hint)
  const images = (retry ? retry.images : shots.value)?.map(image => ({ ...image }))
  const hasImages = !!images?.length
  // 只发图片也允许；此时给模型一句默认指令。
  const prompt = text || (hasImages ? '请看图片。' : '')
  if (!prompt || readonly.value) return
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
    chats.value.unshift({ id, service: service.value, name: model.value.model,
      turns: [], settings: { ...fresh.value }, updated: Date.now() })
    const pinnedTab = targets.value.get('')
    if (pinnedTab) {
      targets.value.set(id, pinnedTab)
      targets.value.delete('')
    }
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
    ...c.settings, id: crypto.randomUUID(), sessionId: c.id, service: c.service, prompt, images,
    targetTabId, editBlock: selection, skills: [...(retry?.skills ?? selectedSkills.value)],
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
  const { id, prompt, images, editBlock: selection, skills } = message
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
  <aside ref="root" class="ai-panel" tabindex="-1" aria-label="橙子 AI" @keydown.esc="closeMenu">
    <header class="row">
      <img :src="orange" width="25" alt="">
      <nav class="row" aria-label="助手视图">
        <button class="row" :aria-pressed="chatting" @click="launch()">
          <MessageCircle />聊天<i v-if="chatBadge" class="badge" role="status" aria-label="有新回复" />
        </button>
        <button class="row" :aria-pressed="panel === 'tasks'" @click="panel = 'tasks'">
          <CalendarClock />定时任务<i v-if="taskBadge" class="badge" role="status" aria-label="有新执行结果" />
        </button>
      </nav>
      <span class="spacer" />
      <template v-if="chatting">
        <button class="ico" title="新对话" @click="newChat"><MessageSquarePlus /></button>
        <button class="ico" title="历史对话" :aria-expanded="menu === 'history'" @click="toggleHistory"><History /></button>
      </template>
      <button class="ico" title="收起助手" @click="panel = ''"><PanelRightClose /></button>
    </header>
    <ChatHistory v-if="menu === 'history'" class="history-list" :list="list" :current="current" :pending="pending"
      @select="openChat" @close="toggleHistory" @remove="remove" />
    <div v-show="chatting" class="chat-view" :inert="menu === 'history'">
    <UiButton v-if="chat" class="title" quaternary size="small" @click="toggleHistory">
      <strong class="clip">{{ chat.turns[0]?.prompt }}</strong><ChevronDown />
    </UiButton>
    <div ref="flow" class="flow" @click="menu = ''" @scroll="onScroll">
      <div v-if="!chat" class="intro">
        <img :src="orange" width="48" alt="">
        <h2>你好，我是橙子</h2>
        <template v-if="!model">
          <p>请先在下方选择模型，或在设置中添加模型服务。</p>
          <button class="suggest" @click="manage('settings', 'model')"><Settings2 />配置模型服务</button>
        </template>
        <template v-else-if="targetError">
          <p>{{ targetError }}，请重新选择或移除目标。</p>
        </template>
        <template v-else-if="block">
          <p v-if="block.regions.length > 1">可以说「把这些区域都删掉」，或「让区域 {{ block.regions[0].number }} 的样式和区域 {{ block.regions[1].number }} 一致」。</p>
          <p v-else>告诉我想怎么改，也可以继续添加同一页面的区域。</p>
          <button v-if="!temporaryEdit && tools && !options.workspace && !block.url.startsWith('file:')" class="suggest" @click.stop="workspace()"><FolderOpen />选择项目源码目录…</button>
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
        <div v-if="turn.editLabel" class="meta clip">编辑区块 · {{ turn.editLabel }}</div>
        <div v-if="turn.images?.length" class="asked-shots">
          <img v-for="(image, index) in turn.images" :key="index" :src="imageURL(image)" alt="随消息发送的图片" />
        </div>
        <div v-if="editing === turn" class="revision">
          <textarea v-model="revision" class="field" rows="4" maxlength="12000" aria-label="编辑提问" @keydown.esc="editing = undefined" />
          <div class="row">
            <span class="spacer" />
            <UiButton size="small" @click="editing = undefined">取消</UiButton>
            <UiButton type="primary" size="small" :disabled="!revision.trim() || !!running" @click="send(revision, 'revise', turn)">重新发送</UiButton>
          </div>
        </div>
        <div v-else class="question" :class="{ folded: !expanded.has(turn.id) }">{{ turn.prompt }}</div>
        <div class="row meta">
          <button class="ico" title="复制提问" @click="copy(turnPrompt(turn))"><Copy /></button>
          <button v-if="!readonly && !running && editing !== turn" class="ico" title="编辑并重新发送" @click="editTurn(turn)"><Pencil /></button>
          <button v-if="!running" class="ico" title="删除这轮问答" @click="deletePair(turn)"><Trash2 /></button>
          <UiButton v-if="turn.prompt.length > 160 || turn.prompt.split('\n').length > 6" size="tiny" quaternary
            @click="expanded.has(turn.id) ? expanded.delete(turn.id) : expanded.add(turn.id)">{{ expanded.has(turn.id) ? '收起' : '展开' }}</UiButton>
          {{ time(turn.started) }}
        </div>
        <div class="row by"><img :src="orange" width="20" alt="">橙子 <span class="muted clip">{{ chat?.name }}</span>
          <span v-if="turn.tokenRate" class="rate" :title="turn.estimatedRate ? '按流式文本估算' : '最近一次模型调用每秒输出的 token 数，含首字等待'">{{ turn.estimatedRate ? '≈' : '' }}{{ turn.tokenRate.toFixed(1) }} token/s</span>
        </div>
        <div class="answer">
        <TurnTimeline :workspace="turn.workspace" :steps="turn.steps" :plan="turn.plan" :running="pending.has(turn.id)"
          :collapsed="turn.collapsed"
          @update:collapsed="collapse(turn, $event)"
          @toggle="toggleStep(turn, $event)" @retry="send(turnPrompt(turn), 'retry', turn)" />
        <ChatPlan v-if="turn !== latest && turn.plan?.length && turn.collapsed === false" :turn="turn" :running="false" />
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
        <div v-if="pending.has(turn.id) && !turn.steps.length && !turn.plan?.length" class="row muted"><LoaderCircle class="spin" />{{ progress[turn.id] || '处理中…' }}</div>
        <div v-else-if="!pending.has(turn.id)" class="row tools">
          <button v-if="turn.text" class="ico" title="复制回答" @click="copy(turn.text)"><Copy /></button>
          <button v-if="!running" class="ico" title="删除这轮问答" @click="deletePair(turn)"><Trash2 /></button>
          <button v-if="turn.text" class="ico" title="保存笔记" @click="saveNote(turn.text)"><NotebookPen /></button>
          <button v-if="!readonly && !running" class="ico" title="重新提问（按需读取当前网页）" @click="send(turnPrompt(turn), 'retry', turn)"><RefreshCw /></button>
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
        <button v-if="!running && chat && !readonly" @click="dispatchNext(chat)">继续发送</button>
      </div>
      <ol>
        <li v-for="(item, index) in waiting" :key="item.id" class="row">
          <span class="number">{{ index + 1 }}</span>
          <span class="clip" :title="item.prompt">{{ item.prompt }}</span>
          <span v-if="item.images?.length" class="row count"><ImagePlus />{{ item.images.length }}</span>
          <span v-if="item.steering" class="steering"><LoaderCircle class="spin" />等待插话</span>
          <template v-else>
            <button v-if="running && !readonly && canSteer(item)" title="转为当前任务的插话" @click="steer(item)">插话</button>
            <button class="ico" title="移出队列" :aria-label="'移出队列，第 ' + (index + 1) + ' 条'" @click="queue.remove(current, item.id)"><X /></button>
          </template>
        </li>
      </ol>
    </section>
    <footer v-if="readonly"><p class="muted">模型服务已变更，原会话只读。</p><button class="primary" @click="newChat">开始新对话</button></footer>
    <footer v-else @dragover.prevent @drop.capture="drop">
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
      <div class="composer" @paste.capture="paste">
        <template v-if="block">
          <div class="row region-actions">
            <SquareDashedMousePointer />
            <span class="clip" :class="{ invalid: targetError }">{{ targetError || '已选 ' + block.regions.length + ' 个区域' }}</span>
            <span class="spacer" />
            <button v-if="!targetError && block.regions.length < MAX_EDIT_REGIONS" class="row add-region"
              :disabled="picking" :title="`添加同页区域，最多 ${MAX_EDIT_REGIONS} 个。按住 Shift 可连续选择`" @click="emit('addRegion', block)">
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
        <div v-if="block && !targetError" class="edit-hint">
          <span v-if="temporaryEdit">仅临时修改当前网页，刷新后恢复<span v-if="vision">。会将选区截图发给模型核对效果</span></span>
          <span v-else-if="tools && block.url.startsWith('file:')">本地源码 · {{ sourcePath(block.url) }}</span>
          <button v-else-if="tools" class="row" @click="menu = menu === 'workspace' ? '' : 'workspace'">
            <FolderOpen />{{ options.workspace ? '源码目录 · ' + shorten(options.workspace) : editHint }}<ChevronDown />
          </button>
          <span v-else>{{ editHint }}</span>
        </div>
        <div v-if="shots.length" class="row shots">
          <figure v-for="(image, index) in shots" :key="index">
            <img :src="imageURL(image)" alt="待发送的图片" />
            <button type="button" class="rm" title="移除图片" @click="shots.splice(index, 1)"><X /></button>
          </figure>
        </div>
        <div class="row attachments">
          <UiButton v-if="tools && !block" size="tiny" class="folder" quaternary :disabled="!!running"
            :title="options.workspace || `默认工作目录：${defaultWorkspace}`" @click="menu = menu === 'workspace' ? '' : 'workspace'">
            <FolderOpen /><span class="clip">{{ options.workspace ? shorten(options.workspace) : '默认目录' }}</span>
          </UiButton>
          <UiButton size="tiny" quaternary class="vision" :loading="uploading"
            :disabled="!vision || shots.length >= MAX_IMAGES"
            :title="vision ? '添加图片（也可粘贴或拖入）' : '当前模型不支持图片输入'"
            @click="pickFiles">
            <ImagePlus /><span v-if="shots.length" class="clip">{{ shots.length }}/{{ MAX_IMAGES }}</span>
          </UiButton>
          <input ref="fileInput" type="file" :accept="IMAGE_TYPES.join(',')" multiple hidden @change="pickedFiles" />
        </div>
        <EditorCm :key="current + service" ref="input" v-model="draft" :skills="model ? skills : []"
          @focus="menu = ''" @selected="selectedSkills = $event" @submit="send(draft, $event ? 'steer' : 'send')" />
        <div class="row controls">
          <ModelPicker :open="menu === 'model'" :disabled="!!running"
            v-model:thinking="options.thinking" v-model:context-window="options.contextWindow"
            v-model:max-output="options.maxOutput"
            @update:open="menu = $event ? 'model' : ''" />
          <span class="spacer" />
          <small v-if="tools && usage > options.contextWindow * .8" class="high" title="上一轮 token 用量与输入估算 / 上下文窗口">≈{{ (usage/1000).toFixed(1) }}/{{ options.contextWindow/1000 }}K</small>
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
    <SchedulePanel v-show="panel === 'tasks'"
      @compose="composeTask" @result="resume" />
  </aside>
</template>

<style scoped>
.ai-panel { height:100%; display:grid; grid-template: auto minmax(0,1fr) / minmax(0,1fr); min-width:0; outline:none; overflow:hidden;
  background:var(--paper); border-left:1px solid var(--line); container-type:inline-size }
header { flex:none; padding:9px 12px 9px 16px; border-bottom:1px solid var(--line); gap:3px }
nav { margin-left:6px; gap:2px }
nav button { position:relative; padding:7px 10px; gap:5px; font-size:13px; color:var(--secondary); border-radius:9px; white-space:nowrap }
nav button:hover { background:var(--hover) }
nav button[aria-pressed=true] { background:var(--tint); color:var(--accent); font-weight:600 }
nav svg { width:15px; height:15px }
@container (width < 370px) { nav button { padding:7px } header { padding-inline:9px } }
.history-list { grid-area:2/1; z-index:2; background:var(--paper) }
.chat-view { grid-area:2/1; display:flex; flex-direction:column; min-width:0; min-height:0 }
.title { align-self:flex-start; max-width:calc(100% - 24px); margin:8px 12px 0; font-size:13px }
.title svg { width:13px }
.flow { flex:1; padding:22px clamp(16px,4cqw,36px); overflow:auto; user-select:text; overflow-wrap:anywhere }
.intro { max-width:400px; margin:clamp(0px,calc(24vh - 145px),92px) auto 0; text-align:center }
.suggest:hover { background:var(--soft) }
.intro h2 { font-size:22px; margin:13px 0 9px }
.intro p,.action p { color:var(--muted); line-height:1.8; margin:6px 0 20px }
.page-context { justify-content:center; font-size:12px; color:var(--secondary); margin:0 2px 12px }
.page-context::before { content:''; width:6px; height:6px; border-radius:50%; background:var(--accent); flex:none }
.suggest { display:flex; align-items:center; width:100%; padding:13px; gap:10px; font-size:13px; border:1px solid var(--line); margin-top:9px; border-radius:12px }
.suggest svg { color:var(--accent) }
article { max-width:800px; margin:0 auto 26px }
.question { white-space:pre-wrap; width:fit-content; max-width:88%; margin-left:auto; padding:9px 13px; background:var(--tint); border-radius:12px 12px 4px; line-height:1.65 }
.interjection { margin-block:14px }
.interjection small { color:var(--accent); margin-right:8px; font-weight:600 }
.folded { display:-webkit-box; -webkit-line-clamp:6; -webkit-box-orient:vertical; overflow:hidden }
.asked-shots { display:flex; flex-wrap:wrap; gap:6px; justify-content:flex-end; max-width:88%; margin-left:auto; margin-bottom:6px }
.asked-shots img { width:96px; height:96px; object-fit:cover; border-radius:10px; border:1px solid var(--ec-border) }
.revision textarea { resize:vertical; width:100%; max-height:40vh; padding:10px; line-height:1.6; margin-bottom:6px }
.rate { margin-left:auto; white-space:nowrap; font-variant-numeric:tabular-nums }
.meta .ico { width:24px; height:24px }
.meta svg { width:14px; height:14px }
.meta { justify-content:flex-end; gap:3px; text-align:right; margin-top:4px; color:var(--muted); font-size:10px }
.by { margin:16px 0 8px; font-weight:600; font-size:13px }
.by span,.tools,.tip { font-size:11px; color:var(--muted); font-weight:400 }
.answer :deep(.answer-body) { font-size:14px; line-height:1.8; color:var(--secondary) }
.tools { gap:2px; margin-top:10px; border-top:1px dashed var(--line); padding-top:3px }
.tools svg { width:15px }
.action { background:var(--soft); padding:14px; margin:12px 0; border-radius:13px }
.action pre { max-height:220px; overflow:auto; white-space:pre-wrap; font-size:12px }
.action .ui-btn + .ui-btn { margin-left:8px }
footer { width:100%; max-width:872px; margin-inline:auto; padding:8px min(4cqw,36px) 18px; position:relative }
.floating-plan { flex:none; margin:0 min(4cqw,36px); box-shadow:var(--shadow); border-radius:10px }
.queue { flex:none; margin:6px min(4cqw,36px) 0; padding:5px 9px; font-size:12px; border-radius:12px; background:var(--soft) }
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
.queue-action.ui-btn { flex:none; padding-inline:9px; font-size:12px; border-radius:9px }
.unread.ui-btn { position:absolute; right:16px; bottom:100%; box-shadow:var(--shadow); background:var(--paper) }
.watch-task { background:linear-gradient(110deg,var(--tint),var(--soft)); padding:11px 14px; border-radius:12px;
  width:100%; margin-bottom:8px; gap:12px; font-size:12px; text-align:left }
.watch-task:hover { box-shadow:inset 0 0 0 1px var(--accent) }
.watch-task .agent-status { flex:none; max-width:65% }
.watch-link { flex:none; margin-left:auto; color:var(--accent); font-weight:550; gap:4px }
.watch-link svg { width:14px; height:14px }
@container (width < 450px) { .watch-task .muted { display:none } }
.composer { background:var(--paper); border:1px solid var(--edge); padding:8px; border-radius:15px; font-size:12px }
.target { width:fit-content; max-width:100%; margin-bottom:6px; padding:3px 5px 3px 9px; border-radius:8px;
  background:var(--tint); color:var(--accent); min-height:28px }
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
.composer:focus-within,.composer:has([aria-expanded=true]) { border-color:var(--focus); box-shadow:0 0 0 3px var(--tint) }
.composer-menu { position:absolute; bottom:calc(100% - 3px); left:12px; right:12px; max-height:245px; overflow:auto; background:var(--paper); border:1px solid var(--line); box-shadow:var(--shadow); padding:12px; border-radius:14px; font-size:13px; z-index:1; display:flex; flex-direction:column; gap:2px }
.composer-menu .ui-btn.active { color:var(--accent); background:var(--tint) }
.composer-menu svg { width:14px; height:14px; flex:none }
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
.controls small { font:10px ui-monospace,monospace; white-space:nowrap }
.high { color:var(--ec-attention) }
.submit.ui-btn { border-radius:50%; width:28px; height:28px; min-height:0; padding:0; flex:none }
.stop.ui-btn { color:var(--ec-danger); border-color:currentColor }
.stop svg { width:12px; height:12px }
.tip { text-align:center; margin-top:7px; font-size:10px }
@container (width < 380px) { .controls small { display:none } .attachments { gap:2px } }
</style>
