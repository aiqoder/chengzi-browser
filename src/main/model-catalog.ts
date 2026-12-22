import { getBuiltinModels, getBuiltinProviders, type BuiltinProvider } from '@earendil-works/pi-ai/providers/all'
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai/models'
import { DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_OUTPUT } from '../shared/context-window'
import type { ModelCapabilities, ModelConfig, ProviderPreset, SessionOptions } from '../shared/types'
import type { AnthropicMessagesCompat, Api, Model, OpenAICompletionsCompat } from '@earendil-works/pi-ai'

/**
 * 查询 pi 自带的模型目录。
 *
 * 目录随 pi 版本更新，是模型能力的唯一权威来源。这里只做「按 ID 查找」，
 * 不复制、不硬编码任何模型知识；pi 新增模型后这里自动生效。
 *
 * 匹配规则：用户手填的 ID 与目录 ID 去掉供应商前缀、统一 `.` 与 `-` 后比较，
 * 这样 `anthropic/claude-sonnet-4.6`、`claude-sonnet-4-6` 都能命中同一条。
 *
 * 选条目规则：同一模型常出现在多个供应商下，api 与 compat 可能不同
 * （`gpt-5` 在 openai 下是 openai-responses、在 openrouter 下是 openai-completions）。
 * 优先匹配当前端点，其次以供应商归属为准：官方条目才代表模型自身形态，聚合商只是转售。
 * 因此 `lookupModel` 可能返回归属条目，即使它的 api 与我们使用的协议不同；
 * 调用方据此只取能力字段（reasoning、maxTokens），并在协议不一致时丢弃 compat。
 */

const normalize = (id: string) => id.toLowerCase().replace(/^[a-z0-9-]+\//, '').replace(/[._]/g, '-')

export type CatalogEntry = { model: Model<Api>; provider: string }

/** 代表模型自身形态的供应商；其余（聚合商、云转售）只作兜底。 */
const owners = new Set([
  'anthropic', 'openai', 'deepseek', 'moonshotai', 'moonshotai-cn', 'minimax', 'minimax-cn',
  'qwen-token-plan', 'qwen-token-plan-cn', 'qwen-token-plan-individual', 'qwen-token-plan-individual-cn',
  'kimi-coding', 'zai', 'mistral', 'groq', 'together', 'baseten', 'cerebras', 'nvidia',
  'meta', 'google', 'google-vertex', 'xai', 'cohere', 'ai21', 'amazon-bedrock'
])

let index: Map<string, CatalogEntry[]> | undefined

function catalog() {
  if (index) return index
  index = new Map()
  for (const provider of getBuiltinProviders()) {
    for (const model of getBuiltinModels(provider)) {
      const key = normalize(model.id)
      const entry = { model, provider }
      const list = index.get(key)
      if (list) list.push(entry)
      else index.set(key, [entry])
    }
  }
  return index
}

/**
 * 按模型 ID 查找目录条目，优先匹配当前端点，再选归属供应商。
 *
 * 返回的条目可能属于与我们不同的协议；调用方需比对 `model.api`，
 * 只有一致时才可采用 `compat`。
 */
export function lookupModel(id: string, endpoint?: string): CatalogEntry | undefined {
  const entries = catalog().get(normalize(id))
  if (!entries?.length) return
  const exact = endpoint && entries.find(entry => entry.model.baseUrl === endpoint)
  if (exact) return exact
  const rank = ({ provider }: CatalogEntry) => (owners.has(provider) ? 0 : 2)
  return entries.slice().sort((a, b) => rank(a) - rank(b))[0]
}

function catalogModel(config: ModelConfig) {
  if (config.provider === 'gateway') {
    const gatewayModel = getBuiltinModels('vercel-ai-gateway').find(model => model.id === config.model)
    if (gatewayModel) return gatewayModel
  }
  return lookupModel(config.model, config.endpoint)?.model
}

/** 自定义连接地址取自用户保存的服务，模型能力和档位映射取自 Pi。 */
export function modelFor(config: ModelConfig, request?: SessionOptions): Model<Api> {
  const { model: id, provider } = config
  // Pi 的 Vercel AI Gateway 使用 Anthropic Messages，模型 ID 保留供应商前缀。
  const gateway = provider === 'gateway'
  const anthropic = provider === 'anthropic' || gateway
  const api = anthropic ? 'anthropic-messages' as const : 'openai-completions' as const
  const found = catalogModel(config)
  const endpoint = config.endpoint.replace(/\/+$/, '')
  const custom = !anthropic && URL.parse(endpoint)?.hostname !== 'api.openai.com'
  const window = Math.min(request?.contextWindow ?? found?.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
    found?.contextWindow ?? Infinity)
  const vision = config.vision ?? found?.input.includes('image') ?? false
  return {
    id, name: config.name || id, provider: gateway ? 'vercel-ai-gateway' : custom ? 'openai-compatible' : provider,
    api,
    // The Anthropic SDK itself appends /v1/messages.
    baseUrl: gateway ? 'https://ai-gateway.vercel.sh' : anthropic ? endpoint.replace(/\/v1$/, '') : endpoint,
    input: vision ? ['text', 'image'] : ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: window,
    // 上下文缩小时，输出预算也必须随之收紧。
    maxTokens: Math.min(found?.maxTokens ?? window, window, request?.maxOutput ?? found?.maxTokens ?? DEFAULT_MAX_OUTPUT),
    // 未收录的模型允许选择 Pi 的通用档位，关闭时不主动发送推理参数。
    reasoning: found?.reasoning ?? (request?.thinking !== 'off'),
    thinkingLevelMap: found?.thinkingLevelMap,
    // 目录的 compat 只描述它自己那条协议；与我们的协议不一致时必须丢弃，
    // 否则会把 responses 之类我们发不出的参数混进来。
    compat: {
      ...(custom && { maxTokensField: 'max_tokens' as const }),
      ...(found && found.api === api ? found.compat : undefined),
      ...(anthropic ? { supportsMessageThreads: false } : custom && { supportsStore: false })
    }
  }
}

export function modelCapabilities(config: ModelConfig): ModelCapabilities {
  const found = catalogModel(config)
  const model = modelFor(config)
  let levels = getSupportedThinkingLevels(model)
  let thinkingToggle = false
  if (config.provider === 'openai') {
    const compat = model.compat as OpenAICompletionsCompat
    // 部分兼容接口会把所有非 off 档位序列化为完全相同的布尔开关。
    const format = compat.thinkingFormat
    thinkingToggle = !compat.supportsThinkingTokenBudget && !compat.thinkingTokenBudgetField &&
      (format === 'qwen-chat-template' || (compat.supportsReasoningEffort === false &&
        ['deepseek', 'qwen', 'zai', 'together'].includes(format ?? '')))
    if (thinkingToggle) {
      const enabled = levels.find(level => level !== 'off')
      levels = levels.filter(level => level === 'off' || level === enabled)
    }
  } else if (model.api === 'anthropic-messages' && (model.compat as AnthropicMessagesCompat).forceAdaptiveThinking &&
      levels.includes('low') && !model.thinkingLevelMap?.minimal) {
    // Pi 将未单独映射的 minimal 和 low 都发送为 low。
    levels = levels.filter(level => level !== 'minimal')
  }
  return {
    contextWindow: found?.contextWindow ?? null,
    maxOutput: found?.maxTokens ?? null,
    levels, thinkingToggle,
    vision: config.vision ?? found?.input.includes('image') ?? false
  }
}

// 仅列出国内服务。套餐专属地址单独标明，避免混用普通 API Key。
const presets: [BuiltinProvider, string][] = [
  ['deepseek', 'DeepSeek'],
  ['moonshotai-cn', '月之暗面 Kimi'],
  ['minimax-cn', 'MiniMax'],
  ['qwen-token-plan-cn', '千问 Token Plan'],
  ['zai-coding-cn', '智谱 GLM Coding'],
  ['xiaomi', '小米 MiMo']
]

export function providerPresets(): ProviderPreset[] {
  const result: ProviderPreset[] = []
  for (const [id, name] of presets) {
    const models = getBuiltinModels(id)
    const first = models[0]
    if (!first || (first.api !== 'openai-completions' && first.api !== 'anthropic-messages')) continue
    const ids = models.filter(m => m.baseUrl === first.baseUrl && m.api === first.api).map(m => m.id)
    // 千问套餐也提供其他厂商的模型，快捷配置优先展示自家模型。
    if (id === 'qwen-token-plan-cn') ids.sort((a, b) => Number(/^qwen/i.test(b)) - Number(/^qwen/i.test(a)))
    result.push({
      name, provider: first.api === 'anthropic-messages' ? 'anthropic' : 'openai',
      endpoint: first.baseUrl, models: ids
    })
  }
  return result
}
