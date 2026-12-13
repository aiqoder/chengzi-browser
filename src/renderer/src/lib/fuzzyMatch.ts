/**
 * 下拉选项的模糊匹配：纯文本子串 + 拼音全拼 / 首字母命中。
 *
 * pinyin-pro 自带几百 KB 词库，只在真正展开带搜索的长列表时才动态加载；
 * 词库到位前先按文案和路径匹配，加载完成后同样的输入会自动补上拼音命中。
 */
export type PinyinFn = (typeof import('pinyin-pro'))['pinyin']

let loading: Promise<PinyinFn | null> | null = null

/** 按需加载 pinyin-pro；加载失败返回 null，搜索退化成纯文本匹配。 */
export function loadPinyin(): Promise<PinyinFn | null> {
  if (!loading) {
    loading = import('pinyin-pro').then((mod) => mod.pinyin).catch(() => null)
  }
  return loading
}

/** 去掉空白、标点和分隔符并统一小写，让「every code」「every-code」「everycode」互为子串。 */
export function normalizeForMatch(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

const CJK = /[㐀-鿿豈-﫿]/
const CACHE_MAX = 500
const cache = new Map<string, { full: string; initials: string }>()

/**
 * 取一段文案的拼音索引：full = 全拼（wodexiangmu），initials = 首字母（wdxm）。
 * 纯英文/数字没有拼音，返回 null，直接走子串匹配。结果按文案缓存，列表反复过滤不重复转换。
 */
export function pinyinIndexOf(
  text: string,
  pinyin: PinyinFn | null
): { full: string; initials: string } | null {
  if (!pinyin || !CJK.test(text)) return null
  const hit = cache.get(text)
  if (hit) return hit
  try {
    const options = { toneType: 'none', type: 'array', nonZh: 'consecutive' } as const
    const full = pinyin(text, options) as unknown as string[]
    const initials = pinyin(text, { ...options, pattern: 'first' }) as unknown as string[]
    const entry = {
      full: normalizeForMatch(full.join('')),
      initials: normalizeForMatch(initials.join(''))
    }
    // 标题类文案数量有限，超过上限直接清空重建，避免长会话里无限增长。
    if (cache.size >= CACHE_MAX) cache.clear()
    cache.set(text, entry)
    return entry
  } catch {
    return null
  }
}
