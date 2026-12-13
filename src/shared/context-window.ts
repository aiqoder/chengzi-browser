export const MIN_CONTEXT_WINDOW = 64_000
export const DEFAULT_CONTEXT_WINDOW = 200_000

export function contextWindows(limit = DEFAULT_CONTEXT_WINDOW) {
  if (limit < MIN_CONTEXT_WINDOW) return []
  const presets = [MIN_CONTEXT_WINDOW, 128_000, DEFAULT_CONTEXT_WINDOW]
  return [...presets.filter(value => value < limit), limit]
}

// Old sessions used 8K / 16K / 32K. Keep the closest available budget,
// without exceeding a model limit explicitly saved by the user.
export function sessionContext(value?: number, limit = DEFAULT_CONTEXT_WINDOW) {
  if (!value) return limit
  return contextWindows(limit).findLast(size => size <= value) ?? Math.min(limit, MIN_CONTEXT_WINDOW)
}
