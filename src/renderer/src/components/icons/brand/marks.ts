import type { Component } from 'vue'
import OpenAIMark from './OpenAIMark.vue'
import GeminiMark from './GeminiMark.vue'
import AnthropicMark from './AnthropicMark.vue'
import DeepSeekMark from './DeepSeekMark.vue'
import MoonshotMark from './MoonshotMark.vue'
import ZhipuMark from './ZhipuMark.vue'
import MiniMaxMark from './MiniMaxMark.vue'
import QwenMark from './QwenMark.vue'

export type BrandKind =
  | 'openai'
  | 'gemini'
  | 'anthropic'
  | 'deepseek'
  | 'moonshot'
  | 'zhipu'
  | 'minimax'
  | 'qwen'
  | 'generic'

/** 已知厂商的官方标记；generic 没有官方标记，退回首字母色块。 */
export const BRAND_MARKS: Record<Exclude<BrandKind, 'generic'>, Component> = {
  openai: OpenAIMark,
  gemini: GeminiMark,
  anthropic: AnthropicMark,
  deepseek: DeepSeekMark,
  moonshot: MoonshotMark,
  zhipu: ZhipuMark,
  minimax: MiniMaxMark,
  qwen: QwenMark
}

/** 按名称里的关键字猜厂商，名字不认识的返回 generic。 */
export function brandKind(name: string | undefined | null): BrandKind {
  const n = (name || '').toLowerCase()
  if (n.includes('openai') || n.includes('gpt')) return 'openai'
  if (n.includes('gemini') || n.includes('google')) return 'gemini'
  if (n.includes('anthropic') || n.includes('claude')) return 'anthropic'
  if (n.includes('deepseek')) return 'deepseek'
  if (n.includes('moonshot') || n.includes('kimi') || n.includes('月之暗面')) return 'moonshot'
  if (n.includes('zhipu') || n.includes('智谱') || n.includes('glm')) return 'zhipu'
  if (n.includes('minimax')) return 'minimax'
  if (n.includes('qwen') || n.includes('通义') || n.includes('千问')) return 'qwen'
  return 'generic'
}

/** 只有认识的厂商才有官方标记可显示。 */
export function brandMark(kind: BrandKind | undefined): Component | null {
  return kind && kind !== 'generic' ? BRAND_MARKS[kind] : null
}

/** generic 兜底标记的文字：名称首个字符（大写）；名为空时用 ?。 */
export function genericMarkLetter(name: string | undefined | null): string {
  const ch = (name || '').trim().charAt(0)
  return ch ? ch.toUpperCase() : '?'
}

/** generic 兜底标记的底色：按名称哈希取色，同一名称始终同色。 */
export function genericMarkColor(name: string | undefined | null): string {
  let hash = 0
  for (const ch of name || '') hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return `hsl(${hash % 360} 52% 46%)`
}
