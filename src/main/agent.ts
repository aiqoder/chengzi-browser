import { randomUUID } from 'node:crypto'
import { Agent, type AgentMessage, type AgentTool, type AgentToolResult, type ThinkingLevel } from '@earendil-works/pi-agent-core'
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { clampThinkingLevel, createProvider, getSupportedThinkingLevels, type Provider } from '@earendil-works/pi-ai/models'
import { calculateContextTokens, estimateContextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { arr, int, obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import type { ChatEvent, ChatRequest, ModelConfig, TimelineStep, TodoItem } from '../shared/types'
import type { BrowserAgent } from './browser-agent'
import { browserHelp } from './browser-agent'
import { lookupModel } from './model-catalog'

interface AgentOptions {
  config: ModelConfig
  key?: string
  request: ChatRequest
  system: string
  content: string
  signal: AbortSignal
  send: (event: ChatEvent) => void
  browser?: BrowserAgent
  runCode: (code: string, timeoutMs: number | undefined, signal: AbortSignal, parent?: string) => Promise<string>
}

type Model = ReturnType<Provider['getModels']>[number]
const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
const maxSteps = 9999
const maxTasks = 4
const maxTodos = 20

/**
 * 由用户配置构造 pi 的模型描述。
 *
 * 模型能力（是否支持思考、思考格式、兼容开关）一律取自 pi 自带目录，
 * 不再用正则猜模型名：目录随 pi 升级自动更新，这里无需跟着改。
 *
 * 两项必须由用户配置决定，不能采用目录值：
 * - `baseUrl`：用户可能指向自建或代理端点，目录里存的是官方地址。
 * - `contextWindow`：同一模型在不同渠道的窗口不一致，以用户填写为准。
 *
 * 目录里查不到（私有部署、内网模型）时不猜：按最保守的方式声明，
 * 宁可少开思考，也不发出模型不支持的参数。
 */
function modelFor(config: ModelConfig, contextWindow = config.contextWindow ?? 200_000): Model {
  const { model: id, provider } = config
  const anthropic = provider === 'anthropic'
  const api = anthropic ? 'anthropic-messages' as const : 'openai-completions' as const
  const entry = lookupModel(id)
  const found = entry?.model
  const endpoint = config.endpoint.replace(/\/+$/, '')
  const custom = !anthropic && URL.parse(endpoint)?.hostname !== 'api.openai.com'
  const window = Math.min(contextWindow, config.contextWindow ?? contextWindow)
  // 用户显式勾选优先，其次目录，最后保守取 false。
  const reasoning = config.reasoning ?? found?.reasoning ?? false
  return {
    id, name: config.name || id, provider: custom ? 'openai-compatible' : provider,
    api,
    // The Anthropic SDK itself appends /v1/messages.
    baseUrl: anthropic ? endpoint.replace(/\/v1$/, '') : endpoint,
    input: ['text'], cost, contextWindow: window,
    // 用户填写的窗口可能小于目录值，上限必须跟着窗口走。
    maxTokens: Math.min(found?.maxTokens ?? window, window, 8192),
    reasoning,
    // 目录的 compat 只描述它自己那条协议；与我们的协议不一致时必须丢弃，
    // 否则会把 responses 之类我们发不出的参数混进来。
    compat: {
      ...(found && found.api === api ? found.compat : undefined),
      ...(anthropic ? { supportsMessageThreads: false } : custom && { supportsStore: false, maxTokensField: 'max_tokens' })
    }
  }
}

export function thinkingLevels(config: ModelConfig): string[] {
  return getSupportedThinkingLevels(modelFor(config))
}

function history(request: ChatRequest, model: Model): AgentMessage[] {
  const timestamp = Date.now()
  return request.history.map(({ role, content }) => role === 'user'
    ? { role, content, timestamp }
    : {
        role, content: [{ type: 'text', text: content }], timestamp,
        model: model.id, api: model.api, provider: model.provider, stopReason: 'stop',
        usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } }
      })
}

function result(value: string | object, isError = false): AgentToolResult {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return { content: [{ type: 'text', text }], details: undefined, isError }
}

const planArgs = obj({
  todos: arr(obj({ text: str({ minLength: 1, maxLength: 200 }), status: oneOf(['pending', 'in_progress', 'completed']) }), { minItems: 1 })
})

function createPlan({ request: { id }, send }: AgentOptions) {
  const items = new Map<string, TodoItem>()
  const tool: AgentTool<typeof planArgs> = {
    name: 'plan', label: '计划', parameters: planArgs,
    description: '首次提交整份计划，之后按原文更新。最多 20 项、1 项进行中；执行成功后自动完成。',
    async execute(_, { todos }) {
      let truncated = false
      const next = new Map(items)
      for (const todo of todos) {
        const text = todo.text.trim()
        if (!text) return result('计划项不能为空', true)
        if (!next.has(text) && next.size >= maxTodos) {
          truncated = true
          continue
        }
        if (items.get(text)?.status === 'completed') continue
        if (todo.status === 'completed') return result('只有成功执行的进行中事项才能完成', true)
        next.set(text, { text, status: todo.status })
      }
      if ([...next.values()].filter(item => item.status === 'in_progress').length > 1) {
        return result('同时只能有一项进行中', true)
      }
      for (const [text, todo] of next) items.set(text, todo)
      const snapshot = [...items.values()]
      send({ id, type: 'plan', todos: snapshot })
      return result({ ok: true, remaining: snapshot.filter(item => item.status !== 'completed').length,
        ...(truncated && { notice: '仅保留前 20 项' }) })
    }
  }
  function complete() {
    const active = [...items.values()].find(item => item.status === 'in_progress')
    if (!active) return
    items.set(active.text, { ...active, status: 'completed' })
    send({ id, type: 'plan', todos: [...items.values()] })
  }
  return { tool, complete }
}

const codeArgs = obj({ code: str({ minLength: 1 }), timeoutMs: opt(int({ minimum: 1, maximum: 600000 })) })
const browserArgs = obj({ action: str(), target: opt(str()), value: opt(str()) })
function browserTool(browser: BrowserAgent): AgentTool<typeof browserArgs> {
  return {
    name: 'browser', label: '浏览器', parameters: browserArgs, executionMode: 'sequential',
    description: browserHelp,
    async execute(_, args, abort) {
      try {
        const data = await browser.run(args, abort)
        return result(typeof data === 'string' ? data : JSON.stringify(data))
      } catch (error) {
        return result(error instanceof Error ? error.message : '浏览器操作失败', true)
      }
    }
  }
}

const taskArgs = obj({
  description: str({ minLength: 1, maxLength: 160 }), prompt: str({ minLength: 1, maxLength: 16000 }),
  tools: opt(arr(oneOf(['codemode']))), model: opt(str())
})

function taskTool(options: AgentOptions, provider: Provider): AgentTool<typeof taskArgs> {
  const { request: { id }, send } = options
  return {
    name: 'task', label: '子任务', parameters: taskArgs,
    description: '委派独立只读子任务，仅回传摘要。同批可并行，最多 4 个；仅当前模型，限一层。',
    async execute(_, { description, prompt, tools, model }, signal = options.signal) {
      if (model && model !== options.config.model) return result('子任务只允许使用当前模型', true)
      const step: TimelineStep = {
        id: randomUUID(), task: true, title: description, args: prompt,
        status: 'running', started: Date.now()
      }
      send({ id, type: 'timeline', step })
      const deadline = AbortSignal.timeout(8 * 60_000)
      const child = AbortSignal.any([signal, deadline])
      let status: TimelineStep['status'] = 'failed'
      let summary = '子任务失败'
      try {
        const output = await executeAgent({ ...options, signal: child, content: prompt }, provider, step.id, tools?.length !== 0)
        summary = output.summary
        status = 'done'
        return result({ ok: true, ...output })
      } catch {
        if (signal.aborted) {
          status = 'cancelled'
          summary = '子任务已取消'
        } else if (deadline.aborted) summary = '子任务超时'
        return result({ ok: false, summary }, true)
      } finally {
        send({ id, type: 'timeline', step: { ...step, status, result: summary, duration: Date.now() - step.started } })
      }
    }
  }
}

// Some compatible hosts put <think> tags in text deltas, even split across chunks.
// Hold only a possible tag prefix, never the contents of a private block.
function visibleText(emit: (text: string) => void) {
  let prefix = ''
  let hidden = false
  return (delta: string, end = false) => {
    const input = prefix + delta
    prefix = ''
    let start = 0
    for (const tag of input.matchAll(/<(\/?)(?:think|thinking|reasoning)>/gi)) {
      if (!hidden && tag.index > start) emit(input.slice(start, tag.index))
      hidden = !tag[1]
      start = tag.index + tag[0].length
    }
    const rest = input.slice(start)
    if (!end) prefix = rest.match(/<\/?[a-z]{0,9}$/i)?.[0] ?? ''
    if (!hidden && rest.length > prefix.length) emit(rest.slice(0, rest.length - prefix.length))
    if (end) hidden = false
  }
}

interface Output { summary: string; steps: number; usage: number }
class AgentLimitError extends Error {}

async function executeAgent(options: AgentOptions, provider: Provider, parent?: string, withTools = true): Promise<Output> {
  const { request, signal, send, content, system, runCode } = options
  const { id, sessionId } = request
  signal.throwIfAborted()
  const model = provider.getModels()[0]
  const plan = createPlan(options)
  let rounds = 0
  let steps = 0
  let tasks = 0
  let usage = 0
  let limit = ''
  let status = 0
  let answer = ''
  let sentText = false
  const code: AgentTool<typeof codeArgs> = {
    name: 'codemode', label: '执行脚本', parameters: codeArgs, executionMode: 'sequential',
    description: '在隔离沙箱中执行 JavaScript，只能使用系统指令提供的能力；输出精简结果。超时默认 60 秒，做视频转码等耗时操作可传 timeoutMs（上限 600000）。',
    async execute(_, { code, timeoutMs }, abort = signal) {
      try {
        return result(await runCode(code, timeoutMs, abort, parent))
      } catch (error) {
        if (abort.aborted) return result('已停止', true)
        // Only user-facing command errors may go back into model context.
        return result(error instanceof Error && error.name === 'CommandError'
          ? error.message : '脚本执行失败或权限不足', true)
      }
    }
  }
  const tools = parent ? [code] : [
    ...(options.browser ? [browserTool(options.browser)] : []), code, plan.tool, taskTool(options, provider)
  ]
  const agent = new Agent({
    initialState: {
      model, tools: withTools ? tools : [], messages: parent ? [] : history(request, model),
      systemPrompt: !withTools ? `${system}\n本次没有工具可用。若任务依赖工具，明确说明未执行，不能推测结果。` :
        parent ? `${system}\n你是只读子任务，仅可使用声明的工具。task 只允许 1 层，不得再委派。只返回最终摘要。` : system,
      thinkingLevel: clampThinkingLevel(model, request.thinking as ThinkingLevel)
    },
    identity: { attribution: null, userAgent: { custom: 'ChengziBrowser' } },
    sessionId: parent ? `${sessionId}:${parent}` : sessionId,
    getApiKey: () => options.key || 'local',
    streamFn: (target, context, stream) => provider.streamSimple(target, context, {
      ...stream, maxRetries: 0, cacheRetention: 'none',
      fetch: (input, init) => fetch(input, { ...init, redirect: 'error' })
    }),
    onResponse: response => { status = response.status },
    onPayload: payload => {
      if (model.api !== 'anthropic-messages') return
      const { thinking } = payload as { thinking?: { display?: string } }
      if (thinking?.display) thinking.display = 'omitted'
    },
    toolExecution: 'parallel',
    async beforeToolCall({ toolCall }) {
      if (toolCall.name === 'task' && ++tasks > maxTasks) return { block: true, reason: '每轮最多 4 个子任务' }
      if (++steps > maxSteps) return { block: true, reason: '已达到工具执行上限' }
    },
    finishTurn({ toolResults, context }) {
      if (signal.aborted) return { action: 'end' }
      if (!toolResults.length) return
      // A single successful sibling must not mark a partly failed batch complete.
      if (!parent && toolResults.some(r => r.toolName !== 'plan') && toolResults.every(r => !r.isError)) {
        plan.complete()
      }
      if (++rounds >= maxSteps || steps >= maxSteps) limit = '已达到工具执行上限，请拆分任务'
      else if (estimateContextTokens(context.messages).tokens >= model.contextWindow) limit = '工具结果超出上下文，请缩小范围'
      if (limit) return { action: 'end' }
    }
  })
  const display = visibleText(value => {
    answer += value
    if (!parent) {
      sentText = true
      send({ id, type: 'text', value })
    }
  })
  agent.subscribe(event => {
    if (signal.aborted) return
    if (event.type === 'turn_start') answer = ''
    if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
      display(event.assistantMessageEvent.delta)
    }
    if (event.type !== 'message_end' || event.message.role !== 'assistant') return
    display('', true)
    const tokens = calculateContextTokens(event.message.usage)
    usage += tokens
    if (!parent && event.message.stopReason !== 'error') {
      send({ id, type: 'usage', tokens: tokens || estimateContextTokens(agent.state.messages).tokens })
    }
  })
  const stop = () => agent.abort()
  signal.addEventListener('abort', stop, { once: true })
  try {
    await agent.prompt(content)
    signal.throwIfAborted()
    if (limit) throw new AgentLimitError(limit)
    const last = agent.state.messages.at(-1)
    if (last?.role === 'assistant' && last.stopReason === 'length') throw new AgentLimitError('回答超出模型输出上限，请缩短问题或调大上下文')
    if (last?.role !== 'assistant' || last.stopReason !== 'stop' || !answer.trim()) {
      // Retry only an explicit rejection of tool declarations, before any output or action.
      if (withTools && !sentText && !rounds && (status === 400 || status === 422) &&
          /(?:tools?.{0,60}(?:unsupported|not supported|not allowed)|(?:unsupported|not support|unknown).{0,60}tools?)/i.test(agent.state.errorMessage ?? '')) {
        return executeAgent(options, provider, parent, false)
      }
      if (status >= 400) throw new AgentLimitError(`模型请求失败（HTTP ${status}）· ${options.config.endpoint}`)
      throw new Error('模型未返回完整回答')
    }
    return { summary: answer.trim().slice(0, 4000), steps, usage }
  } finally {
    signal.removeEventListener('abort', stop)
    await agent.waitForIdle()
    agent.reset()
  }
}

/** Accept a per-run provider so offline tests can use pi's faux stream without global state. */
export async function runWithProvider(options: AgentOptions, provider: Provider): Promise<void> {
  try {
    await executeAgent(options, provider)
  } catch (error) {
    if (options.signal.aborted) throw new DOMException('已停止', 'AbortError')
    if (error instanceof AgentLimitError) throw error
    throw new Error('模型请求失败，请检查服务、模型和密钥，或缩短上下文后重试')
  }
}

export async function runAgent(options: AgentOptions): Promise<void> {
  const { config, request, key } = options
  if (config.provider !== 'anthropic' && config.provider !== 'openai') throw new Error('不支持的模型协议')
  const model = modelFor(config, request.contextWindow)
  const provider = createProvider({
    id: model.provider, baseUrl: model.baseUrl, models: [model],
    auth: { apiKey: { name: 'API Key', resolve: async () => ({ auth: { apiKey: key || 'local' } }) } },
    api: config.provider === 'anthropic' ? anthropicMessagesApi() : openAICompletionsApi()
  })
  await runWithProvider(options, provider)
}
