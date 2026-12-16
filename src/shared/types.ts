/** 仅供观看操作的临时状态，坐标是相对于网页视口的比例。 */
export interface AgentTarget {
  label: string
  x: number
  y: number
  width: number
  height: number
}

export interface AgentActivity extends Pick<TimelineStep, 'id' | 'title' | 'status' | 'started'> {
  runId: string
  effect?: 'scan' | 'click'
  target?: AgentTarget
}

export interface Tab {
  id: string
  url: string
  title: string
  profile: string
  page?: import('./browser-extra').ManagementPage
  zoom?: number
  favicon?: string
  loading: boolean
  back: boolean
  forward: boolean
  error?: string
  muted?: boolean
  locked?: boolean
  activity?: AgentActivity
  scheduled?: boolean
  selected?: boolean
}

export interface BrowserState {
  tabs: Tab[]
  closed?: Tab[]
  active: string
  autoCloseAI: boolean
  profiles: { id: string; name: string; private?: boolean; color?: string; tabCount?: number; hasPages?: boolean; taskId?: string }[]
  downloads?: import('./browser-extra').Download[]
}
export type BrowserAction =
  | import('./browser-extra').ExtraAction
  | { type: 'open'; url?: string; profile?: string; after?: string }
  | { type: 'navigate'; url: string }
  | { type: 'switch' | 'close'; id: string }
  | { type: 'restore-tab'; id: string }
  | { type: 'back' | 'forward' | 'stop' | 'restore' }
  | { type: 'reload'; id?: string }
  | { type: 'duplicate'; id: string }
  | { type: 'mute'; id: string; muted: boolean }
  | { type: 'close-others' | 'close-right' | 'close-left'; id: string }
  | { type: 'profile'; name: string }
  | { type: 'switch-profile'; id: string }
  | { type: 'auto-close-ai'; enabled: boolean }
  | { type: 'move'; id: string; index: number }
  | { type: 'find'; text: string; next?: boolean; backwards?: boolean }
  | { type: 'zoom'; delta: number }

export interface Rect { x: number; y: number; width: number; height: number }
export interface Page { title: string; url: string; text: string; selection: string }
export interface Site { title: string; url: string; time: number; profile: string; favicon?: string; folder?: string }
export type Shortcut = 'new' | 'close' | 'restore' | 'address' | 'find' | 'settings' | 'bookmark' |
  'bookmarks' | 'bookmarkBar' | 'downloads' | 'menu' |
  'history' | 'chat' | 'reload' | 'next' | 'previous' | 'back' | 'forward' | 'zoomIn' | 'zoomOut' | 'zoomReset'
export type Provider = 'gateway' | 'openai' | 'anthropic'
export interface ModelConfig {
  provider: Provider; endpoint: string; model: string; hasKey: boolean
  /** 该服务已添加的模型，model 为当前使用的一个。旧配置只有 model。 */
  models?: string[]
  id?: string; name?: string; contextWindow?: number; reasoning?: boolean
  /** 单次回答的最大输出 tokens。未设置时按 8K 保守取值。 */
  maxOutput?: number
  /** 是否接受图片输入。未设置时按模型目录自动判断。 */
  vision?: boolean
}
export interface ImageAttachment {
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
  /** base64，不含 data: 前缀 */
  data: string
}
export interface SessionOptions {
  workspace: string | null
  thinking: string
  contextWindow: number
  maxOutput: number
}
export interface ChatRequest extends SessionOptions {
  id: string
  sessionId: string
  targetTabId?: string
  profile: string
  service: string
  skills: string[]
  prompt: string
  /** 随本条消息发送的图片，只作用于当前提问，不进历史文本。 */
  images?: ImageAttachment[]
  /** 地址栏选定的搜索引擎前缀，Agent 自己开结果页时用。 */
  engine?: string
  history: { role: 'user' | 'assistant'; content: string }[]
  skippedMessages?: number
}
export interface Proposal { type: 'open' | 'search' | 'find'; value: string }
export interface TimelineStep {
  id: string; title: string; args: string; result?: string
  status: 'running' | 'done' | 'failed' | 'cancelled'
  started: number; duration?: number; expanded?: boolean; parent?: string; task?: boolean
}
export interface TodoItem { text: string; status: 'pending' | 'in_progress' | 'completed' }
export interface Turn {
  id: string
  prompt: string
  text: string
  steps: TimelineStep[]
  /** 随提问附带的图片，按已压缩的 base64 保存在会话里用于回显。 */
  images?: ImageAttachment[]
  plan?: TodoItem[]
  collapsed?: boolean
  planCollapsed?: boolean
  started: number
  duration?: number
  tokens?: number
  error?: string
  action?: Proposal
  skills: string[]
}
export interface Chat {
  id: string; profile: string; service: string; name: string; turns: Turn[]
  settings: SessionOptions; updated: number
  schedule?: { id: string; title: string }
}
export type ChatEvent =
  | { id: string; type: 'timeline'; step: TimelineStep }
  | { id: string; type: 'plan'; todos: TodoItem[] }
  | { id: string; type: 'usage'; tokens: number }
  | { id: string; type: 'text' | 'step' | 'error' | 'status'; value: string }
  | { id: string; type: 'proposal'; action: Proposal }
  | { id: string; type: 'end' }

export interface BackgroundTask {
  id: string
  command: string
  cwd: string
  started: number
  status: 'running' | 'done' | 'failed' | 'stopped'
  exitCode?: number | null
}
export interface BackgroundOutput extends BackgroundTask { output: string; truncated: boolean }

export interface TaskSpec {
  title: string
  prompt: string
  frequency: 'once' | 'daily' | 'weekly' | 'interval'
  time?: string
  date?: string
  days?: number[]
  minutes?: number
}
export interface ScheduledTask extends TaskSpec {
  id: string
  profile: string
  enabled: boolean
  next: number | null
  last?: { started: number; status: 'running' | 'done' | 'failed'; error?: string; chatId?: string; runId?: string }
}
export type TaskChange =
  | ({ action: 'create' } & TaskSpec)
  | ({ action: 'update'; id: string } & Partial<TaskSpec>)
  | { action: 'pause' | 'resume' | 'delete'; id: string }

export interface UpdateStatus { busy: boolean; message: string }

export interface Bridge {
  platform: string
  updateStatus(): Promise<UpdateStatus>
  checkUpdate(): Promise<void>
  onUpdateStatus(callback: (status: UpdateStatus) => void): () => void
  state(): Promise<BrowserState>
  act(action: BrowserAction): Promise<void>
  bounds(rect: Rect | null): void
  preview(id: string): Promise<string>
  taskPreview(id: string): Promise<{ image?: string; text?: string }>
  settings(): Promise<ModelConfig | null>
  providers(): Promise<ModelConfig[]>
  activateProvider(id: string, model?: string): Promise<ModelConfig>
  removeProvider(id: string): Promise<ModelConfig | null>
  probe(config: ModelConfig, key?: string): Promise<{ models: string[]; ms: number }>
  capabilities(): Promise<{ vision: boolean; maxOutput: number | null; contextWindow: number | null }>
  /** 按模型 ID 查 pi 目录声明的上下文 / 最大输出；查不到时字段为 null。 */
  catalog(modelId: string): Promise<{ contextWindow: number | null; maxOutput: number | null } | null>
  skills(): Promise<{ name: string; description: string }[]>
  levels(): Promise<string[]>
  workspace(profile: string, path?: string): Promise<string | null>
  droppedDirectory(file: File): string
  recent(): Promise<{ home: string; paths: string[] }>
  schedules(profile: string): Promise<ScheduledTask[]>
  changeSchedule(profile: string, change: TaskChange): Promise<void>
  onSchedulesChanged(callback: (change: { profile: string; completed?: string }) => void): () => void
  onScheduledChat(callback: (chat: Chat) => void): () => void
  backgroundTasks(profile: string, sessionId: string): Promise<BackgroundTask[]>
  backgroundOutput(profile: string, sessionId: string, id: string): Promise<BackgroundOutput>
  stopBackground(profile: string, sessionId: string, id: string): Promise<void>
  dismissBackground(profile: string, sessionId: string, id: string): Promise<void>
  onBackgroundChanged(callback: (sessionId: string) => void): () => void
  sessions(): Promise<Chat[]>
  saveSession(chat: Chat): Promise<void>
  deleteSession(id: string): Promise<void>
  resetData(): Promise<void>
  ollamaModels(): Promise<string[]>
  save(config: ModelConfig, key?: string): Promise<ModelConfig>
  ask(request: ChatRequest): Promise<void>
  stop(id: string): void
  onState(callback: (state: BrowserState) => void): () => void
  onVisit(callback: (site: Site) => void): () => void
  onShortcut(callback: (shortcut: Shortcut) => void): () => void
  onChat(callback: (event: ChatEvent) => void): () => void
  onFind(callback: (result: { index: number; count: number }) => void): () => void
}
