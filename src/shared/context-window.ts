import type { ModelCapabilities, SessionOptions } from './types'

export const DEFAULT_CONTEXT_WINDOW = 200_000
export const DEFAULT_MAX_OUTPUT = 16_384
const FALLBACK_CONTEXT_LIMIT = 2_000_000
const FALLBACK_OUTPUT_LIMIT = 1_000_000
const CONTEXT_PRESETS = [8_000, 16_000, 32_000, 64_000, 128_000, 200_000, 256_000, 400_000, 512_000, 1_000_000]
const OUTPUT_PRESETS = [1_024, 2_048, 4_096, 8_192, 16_384, 32_768, 65_536, 131_072, 262_144, 524_288]
export const thinkingNames: Record<string, string> = {
  off: '关闭', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高'
}
const thinkingOrder = Object.keys(thinkingNames)

function validSize(value?: number) {
  return value && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

// 目录未收录的模型仍可选择完整档位。默认值只用于初始化，不作为上限。
export function sessionOptions(caps?: ModelCapabilities, saved?: Partial<SessionOptions>) {
  const contextWindow = Math.min(
    validSize(saved?.contextWindow) ?? caps?.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
    caps?.contextWindow ?? FALLBACK_CONTEXT_LIMIT
  )
  // 默认值取保守的 16K，目录里的 maxTokens 往往等于整个上下文窗口，只能当上限用。
  const maxOutput = Math.min(
    validSize(saved?.maxOutput) ?? DEFAULT_MAX_OUTPUT,
    caps?.maxOutput ?? FALLBACK_OUTPUT_LIMIT, contextWindow
  )
  const levels = caps?.levels ?? []
  // 与 Pi 的 clampThinkingLevel 一致。切换模型或合并重复档位时，优先取不低于原值的最近档位。
  const rank = thinkingOrder.indexOf(saved?.thinking ?? 'off')
  const thinking = levels.find(level => level === saved?.thinking)
    ?? levels.find(level => thinkingOrder.indexOf(level) >= rank)
    ?? levels.at(-1) ?? 'off'
  return { workspace: saved?.workspace ?? null, contextWindow, maxOutput, thinking }
}

// 保留目录精确上限和旧会话里的有效值，即使它们不在常用档位中。
function choices(presets: number[], limit: number, current: number) {
  return [...new Set([...presets, limit, current])].filter(size => size > 0 && size <= limit).sort((a, b) => a - b)
}

export function sessionChoices(caps: ModelCapabilities, settings: SessionOptions) {
  return {
    windows: choices(CONTEXT_PRESETS, caps.contextWindow ?? FALLBACK_CONTEXT_LIMIT, settings.contextWindow),
    outputs: choices(OUTPUT_PRESETS, Math.min(caps.maxOutput ?? FALLBACK_OUTPUT_LIMIT, settings.contextWindow), settings.maxOutput)
  }
}
