import { getBuiltinModels, getBuiltinProviders } from '@earendil-works/pi-ai/providers/all'
import type { Api, Model } from '@earendil-works/pi-ai'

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
 * 这里**以供应商归属为准**：官方条目才代表模型自身形态，聚合商只是转售。
 * 因此 `lookupModel` 返回归属条目，即使它的 api 与我们使用的协议不同；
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
 * 按模型 ID 查找目录条目，优先归属供应商。
 *
 * 返回的条目可能属于与我们不同的协议；调用方需比对 `model.api`，
 * 只有一致时才可采用 `compat`。
 */
export function lookupModel(id: string): CatalogEntry | undefined {
  const entries = catalog().get(normalize(id))
  if (!entries?.length) return
  const rank = ({ provider }: CatalogEntry) => (owners.has(provider) ? 0 : 2)
  return entries.slice().sort((a, b) => rank(a) - rank(b))[0]
}

/**
 * 是否接受图片输入。
 *
 * 用户显式设置优先，其次查模型目录；目录里没有的私有模型按不支持处理，
 * 避免把图片地址发给不接受图片的服务而整轮失败。
 */
export function supportsImages(config: { model: string; vision?: boolean }): boolean {
  if (typeof config.vision === 'boolean') return config.vision
  return lookupModel(config.model)?.model.input.includes('image') ?? false
}

/** 目录里该模型声明的最大输出 tokens；查不到时返回 null，交给用户按服务实际情况填。 */
export function maxOutputLimit(model: string): number | null {
  return lookupModel(model)?.model.maxTokens ?? null
}

/** 目录里该模型声明的上下文窗口；查不到时返回 null，交给用户按服务实际情况填。 */
export function contextWindowLimit(model: string): number | null {
  return lookupModel(model)?.model.contextWindow ?? null
}
