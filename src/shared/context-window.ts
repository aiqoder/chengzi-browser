export const MIN_CONTEXT_WINDOW = 64_000
export const DEFAULT_CONTEXT_WINDOW = 200_000

/** 设置页与会话菜单共用的上下文档位；取自 pi 目录里常见的窗口值。 */
export const CONTEXT_PRESETS = [128_000, 200_000, 256_000, 400_000, 512_000, 1_000_000]
export const OUTPUT_PRESETS = [8_192, 16_384, 32_768, 65_536, 131_072]
export const DEFAULT_MAX_OUTPUT = 8_192

/**
 * 在上限内可选的上下文档位：与设置页 CONTEXT_PRESETS 一致，
 * 并始终带上 limit 本身（用户或 pi 目录给出的精确值）。
 */
export function contextWindows(limit = DEFAULT_CONTEXT_WINDOW) {
  if (limit < MIN_CONTEXT_WINDOW) return []
  const presets = CONTEXT_PRESETS.filter(value => value <= limit)
  return [...new Set([...presets, limit])].sort((a, b) => a - b)
}

// Old sessions used 8K / 16K / 32K. Keep the closest available budget,
// without exceeding a model limit explicitly saved by the user.
export function sessionContext(value?: number, limit = DEFAULT_CONTEXT_WINDOW) {
  if (!value) return limit
  return contextWindows(limit).findLast(size => size <= value) ?? Math.min(limit, MIN_CONTEXT_WINDOW)
}
