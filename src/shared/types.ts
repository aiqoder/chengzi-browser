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

export interface TabGroup {
  id: string
  title: string
  /** AI 组的 id 为会话 id，手动组使用独立 UUID。 */
  ai?: boolean
  taskId?: string
  handoffTabId?: string
}

export interface Tab {
  id: string
  documentId?: string
  url: string
  title: string
  groupId?: string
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
  translation?: import('./translation').PageTranslation
}

export interface HttpAuthPrompt {
  requestId: string
  origin: string
  scheme: string
  retry: boolean
  realm?: string
  saved?: { name: string; hasPassword: boolean }[]
  autofill?: boolean
  offerSave?: boolean
}

export type HttpAuthCredentials =
  | { username: string; password: string; remember?: boolean }
  | { username: string; useSaved: true }

export interface BrowserState {
  privacy?: import('./privacy').PrivacySettings
  siteOrigin?: string
  httpAuth?: HttpAuthPrompt
  translation?: import('./translation').TranslationSettings
  tabs: Tab[]
  groups: TabGroup[]
  closed?: Tab[]
  active: string
  downloads?: import('./browser-extra').Download[]
}
export type BrowserAction =
  | { type: 'http-auth'; requestId: string; credentials?: HttpAuthCredentials }
  | import('./translation').TranslationAction
  | import('./browser-extra').ExtraAction
  | { type: 'open'; url?: string; after?: string }
  | { type: 'navigate'; url: string }
  | { type: 'switch' | 'close'; id: string }
  | { type: 'restore-tab'; id: string }
  | { type: 'back' | 'forward' | 'stop' | 'restore' }
  | { type: 'reload'; id?: string }
  | { type: 'duplicate'; id: string }
  | { type: 'mute'; id: string; muted: boolean }
  | { type: 'close-others' | 'close-right' | 'close-left'; id: string }
  | { type: 'group-tab'; id: string; groupId?: string }
  | { type: 'ungroup-tab'; id: string }
  | { type: 'close-group'; groupId: string }
  | import('./privacy').PrivacyAction
  | { type: 'move'; id: string; index: number }
  | { type: 'find'; text: string; next?: boolean; backwards?: boolean }
  | { type: 'zoom'; delta: number }

export interface Rect { x: number; y: number; width: number; height: number }
export interface Page { title: string; url: string; text: string; selection: string }
export interface Site { title: string; url: string; time: number; favicon?: string; folder?: string }
export type Shortcut = 'new' | 'close' | 'restore' | 'address' | 'find' | 'settings' | 'bookmark' |
  'bookmarks' | 'bookmarkBar' | 'downloads' | 'menu' |
  'history' | 'chat' | 'reload' | 'next' | 'previous' | 'back' | 'forward' | 'zoomIn' | 'zoomOut' | 'zoomReset'
export type Provider = 'gateway' | 'openai' | 'anthropic'
export interface ModelConfig {
  provider: Provider; endpoint: string; model: string; hasKey: boolean
  /** 该服务已添加的模型，model 为当前使用的一个。旧配置只有 model。 */
  models?: string[]
  id?: string; name?: string
  /** 是否接受图片输入。未设置时按模型目录自动判断。 */
  vision?: boolean
}
export interface ModelCapabilities {
  contextWindow: number | null
  maxOutput: number | null
  levels: import('@earendil-works/pi-ai').ModelThinkingLevel[]
  /** 当前协议只能开关思考，不能区分强度。 */
  thinkingToggle?: boolean
  vision: boolean
}
export interface ActiveModel extends ModelConfig {
  capabilities: ModelCapabilities
}
export interface ProviderPreset {
  name: string
  provider: 'openai' | 'anthropic'
  endpoint: string
  models: string[]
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
  pluginId?: string
  id: string
  sessionId: string
  targetTabId?: string
  /** 排队时的活动标签，不改变显式指定网页的锁定策略。 */
  initialTabId?: string
  selectedElements?: import('./element-selection').ElementSelection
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
  output?: { path: string; bytes?: number; directory?: boolean }
  id: string; title: string; args: string; result?: string
  status: 'running' | 'done' | 'failed' | 'cancelled'
  started: number; duration?: number; expanded?: boolean; parent?: string; task?: boolean
}
export interface TodoItem { text: string; status: 'pending' | 'in_progress' | 'completed' }
export interface Turn {
  id: string
  prompt: string
  steering?: { prompt: string; offset: number }[]
  editLabel?: string
  workspace?: string
  text: string
  steps: TimelineStep[]
  /** 随提问附带的图片，按已压缩的 base64 保存在会话里用于回显。 */
  images?: ImageAttachment[]
  plan?: TodoItem[]
  collapsed?: boolean
  started: number
  duration?: number
  tokens?: number
  outputLimit?: number
  outputTokens?: number
  tokenRate?: number
  estimatedRate?: boolean
  error?: string
  action?: Proposal
  skills: string[]
}
export interface Chat {
  pluginId?: string
  id: string; service: string; name: string; turns: Turn[]
  settings: SessionOptions; updated: number
  schedule?: { id: string; title: string }
}
export type ModelPhase = 'waiting' | 'thinking' | 'preparing' | 'executing' | 'compacting' | 'answering'
export interface TurnActivity {
  phase: ModelPhase | 'stopping'
  updated: number
  thinkingChars?: number
}
export type ChatEvent =
  | { id: string; type: 'steering'; messageId: string; prompt: string }
  | { id: string; type: 'workspace'; value: string }
  | { id: string; type: 'timeline'; step: TimelineStep }
  | { id: string; type: 'plan'; todos: TodoItem[] }
  | { id: string; type: 'usage'; tokens: number; rate?: number; outputLimit?: number; outputTokens?: number }
  | { id: string; type: 'status'; value: ModelPhase; thinkingChars?: number }
  | { id: string; type: 'text' | 'step' | 'error'; value: string }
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
  enabled: boolean
  next: number | null
  last?: { started: number; status: 'running' | 'done' | 'failed'; error?: string; chatId?: string; runId?: string }
}
export type TaskChange =
  | ({ action: 'create' } & TaskSpec)
  | ({ action: 'update'; id: string } & Partial<TaskSpec>)
  | { action: 'pause' | 'resume' | 'delete'; id: string }

export interface UpdateStatus { busy: boolean; message: string }

export type HttpAuthScope = { origin: string; auth: { scheme: string; realm: string } }
export type LoginKey = { origin: string; name: string; auth?: HttpAuthScope['auth'] }
export type LoginChange =
  | { action: 'autofill' | 'offerSave'; enabled: boolean }
  | ({ action: 'remove' | 'forgetPassword' } & LoginKey)
  | ({ action: 'add' | 'update'; password: string } & LoginKey)
export type LoginSettings = { offerSave: boolean; autofill: boolean; accounts: (LoginKey & { hasPassword: boolean })[] }

export interface Bridge {
  extensions(change?: import('./extensions').ExtensionChange): Promise<import('./extensions').ExtensionItem[]>
  onExtensionsChanged(callback: (items: import('./extensions').ExtensionItem[]) => void): () => void
  logins(change?: LoginChange): Promise<LoginSettings>
  platform: string
  updateStatus(): Promise<UpdateStatus>
  useTrash(enabled?: boolean): Promise<boolean>
  checkUpdate(): Promise<void>
  onUpdateStatus(callback: (status: UpdateStatus) => void): () => void
  state(): Promise<BrowserState>
  act(action: BrowserAction): Promise<void>
  bounds(rect: Rect | null): void
  panelBounds(rect: Rect | null): void
  setThemeSource(source: 'system' | 'dark' | 'light'): void
  preview(id: string): Promise<string>
  pickBlock(id: string | null, existing?: import('./element-selection').RegionId[]): Promise<import('./element-selection').ElementSelection | null>
  taskPreview(id: string): Promise<{ image?: string; text?: string }>
  settings(): Promise<ActiveModel | null>
  providers(): Promise<ModelConfig[]>
  activateProvider(id: string, model?: string): Promise<ActiveModel>
  removeProvider(id: string): Promise<ActiveModel | null>
  probe(config: ModelConfig, key?: string): Promise<{ models: string[]; ms: number }>
  providerPresets(): Promise<ProviderPreset[]>
  skills(): Promise<{ name: string; description: string }[]>
  revealFile(path: string, workspace?: string): Promise<boolean>
  workspace(path?: string | null): Promise<string | null>
  /** 在系统文件管理器中打开工作目录；path 为空时打开 sessionId 的默认目录。 */
  openFolder(path?: string | null, sessionId?: string): Promise<boolean>
  droppedPath(file: File): string
  recent(): Promise<{ home: string; paths: string[]; selected?: string | null }>
  schedules(): Promise<ScheduledTask[]>
  changeSchedule(change: TaskChange): Promise<void>
  onSchedulesChanged(callback: (change: { completed?: string; removed?: string[] }) => void): () => void
  onScheduledChat(callback: (chat: Chat) => void): () => void
  backgroundTasks(sessionId: string): Promise<BackgroundTask[]>
  backgroundOutput(sessionId: string, id: string): Promise<BackgroundOutput>
  stopBackground(sessionId: string, id: string): Promise<void>
  dismissBackground(sessionId: string, id: string): Promise<void>
  onBackgroundChanged(callback: (sessionId: string) => void): () => void
  sessions(): Promise<Chat[]>
  saveSession(chat: Chat): Promise<void>
  deleteSession(id: string): Promise<void>
  resetData(): Promise<void>
  ollamaModels(): Promise<string[]>
  save(config: ModelConfig, key?: string): Promise<ActiveModel>
  ask(request: ChatRequest): Promise<void>
  steer(id: string, messageId: string, prompt: string): Promise<void>
  stop(id: string): void
  onState(callback: (state: BrowserState) => void): () => void
  onVisit(callback: (site: Site) => void): () => void
  onShortcut(callback: (shortcut: Shortcut) => void): () => void
  onChat(callback: (event: ChatEvent) => void): () => void
  onFind(callback: (result: { index: number; count: number }) => void): () => void
}
