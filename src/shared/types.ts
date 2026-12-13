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
}

export interface BrowserState {
  tabs: Tab[]
  closed?: Tab[]
  active: string
  profiles: { id: string; name: string; private?: boolean; color?: string }[]
  downloads?: import('./browser-extra').Download[]
}
export type BrowserAction =
  | import('./browser-extra').ExtraAction
  | { type: 'open'; url?: string; profile?: string }
  | { type: 'navigate'; url: string }
  | { type: 'switch' | 'close'; id: string }
  | { type: 'restore-tab'; id: string }
  | { type: 'back' | 'forward' | 'reload' | 'stop' | 'restore' }
  | { type: 'profile'; name: string }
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
}
export type SearchMode = 'auto' | 'always' | 'off'
export interface SessionOptions {
  workspace: string | null
  thinking: string
  contextWindow: number
}
export interface ChatRequest extends SessionOptions {
  id: string
  sessionId: string
  profile: string
  service: string
  skills: string[]
  prompt: string
  search?: SearchMode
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
}
export type ChatEvent =
  | { id: string; type: 'timeline'; step: TimelineStep }
  | { id: string; type: 'plan'; todos: TodoItem[] }
  | { id: string; type: 'usage'; tokens: number }
  | { id: string; type: 'text' | 'step' | 'error' | 'status'; value: string }
  | { id: string; type: 'proposal'; action: Proposal }
  | { id: string; type: 'end' }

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
  settings(): Promise<ModelConfig | null>
  providers(): Promise<ModelConfig[]>
  activateProvider(id: string, model?: string): Promise<ModelConfig>
  removeProvider(id: string): Promise<ModelConfig | null>
  probe(config: ModelConfig, key?: string): Promise<{ models: string[]; ms: number }>
  skills(): Promise<{ name: string; description: string }[]>
  levels(): Promise<string[]>
  workspace(profile: string, path?: string): Promise<string | null>
  droppedDirectory(file: File): string
  recent(): Promise<{ home: string; paths: string[] }>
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
