import { XMLParser } from 'fast-xml-parser'
import type { SearchMode } from '../shared/types'

interface SearchPlan {
  kind: 'headlines' | 'news' | 'web'
  query: string
  period: 'today' | 'yesterday' | 'week'
}
export interface SearchHit {
  title: string
  url: string
  source: string
  snippet: string
  published?: string
}

// Only use the current user input. Neither page contents, model output nor
// conversation history can become a query or a fetch destination.
export function planSearch(prompt: string, mode: SearchMode = 'auto'): SearchPlan | undefined {
  const text = prompt.trim()
  if (!text || mode === 'off' || /(?:不要|不用|无需|禁止|别|不)(?:再)?(?:上网|联网|搜索|检索)|离线回答|do not (?:search|browse)/i.test(text)) return
  // Page operations (especially form contents) are not public search queries.
  if (/点击|填写|填入|输入框|下拉框|滚动|截图|下载视频|控件|控制台|当前网页|当前标签页|选中文字|\b(?:click|fill|scroll|screenshot|this page|current tab)\b/i.test(text)) return
  const explicit = /^(?:请你?|能否|麻烦)?(?:帮我|给我)?\s*(?:上网|联网|全网|网上|搜索|搜一下|搜一搜|搜下|查询|查一下|查查|查下|检索|search(?: for)?\b|look up\b)/i
  const news = /新闻|热点|热搜|热榜|头条|要闻|时事|发生了?什么|大事|最新(?:动态|消息|资讯)|\b(?:news|headlines|trending)\b/i.test(text)
  const current = /最新|实时|今日|今天|目前|现在|最近|近期|本周|昨天|昨日|\b(?:today|latest|current|yesterday)\b/i.test(text)
  const publicInfo = /天气|气温|价格|汇率|行情|赛事|比分|赛程|发布|版本|政策|公告|票价|开盘|股价|预报|weather|prices?|score|release|version/i.test(text)
  if (mode === 'auto') {
    if (/当前(?:页|网页|标签)|本页|此页|选中|选区|这篇|这[个些]网页|页内|this page|selected text/i.test(text)) return
    if (/^(?:请|帮我|请帮我)?(?:打开|访问|翻译|改写|润色|写一|创作|open\b|translate\b)/i.test(text)) return
    if (!explicit.test(text) && !/联网搜索|上网查|网上搜/i.test(text)) {
      if (!news && !(current && publicInfo)) return
      if (/我的|我们|内部|私密|个人|草稿|润色|改写|翻译|写一篇|我的电脑|手机热点|无线热点|热点怎么/.test(text)) return
    }
  }

  const query = text.replace(explicit, '').replace(/^(?:搜索|搜一下|检索|查询|一下|搜|查)?[：:\s]*/, '')
    .replace(/[？?。！!]+$/, '').trim()
  if (!query) return
  const period = /昨天|昨日|yesterday/i.test(query) ? 'yesterday'
    : /今天|今日|当天|today/i.test(query) ? 'today' : 'week'
  if (news) {
    const topic = query
      .replace(/今天|今日|昨天|昨日|最近|近期|实时|当前|本周|这周|最新|现在|热点|热门|热搜|热榜|新闻|要闻|时事|大事|发生了?什么|头条|资讯|消息|动态/g, ' ')
      .replace(/有哪些|有什么|哪些|什么|发生|值得关注|汇总|一下|总结|整理|帮我|给我|看看|看下|列出|推荐|报道|重要|主要|关于|几条|[一二三四五六七八九十\d]+条/g, ' ')
      .replace(/\b(?:what|are|the|top|today|yesterday|latest|news|headlines|trending|some|show|me|give|on|about|s)\b/gi, ' ')
      .replace(/[\s，,：:'’]+/g, ' ').trim().replace(/^[请的了有吗呢啊 ]+|[的了有吗呢啊 ]+$/g, '')
    if (!topic) return { kind: 'headlines', query: '要闻', period: /本周|这周|最近一周/.test(query) ? 'week' : period === 'week' ? 'today' : period }
    return { kind: 'news', query: topic, period }
  }
  return { kind: 'web', query, period }
}

export function localTime(date: Date) {
  const two = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${two(date.getMonth()+1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`
}

async function download(url: string, signal: AbortSignal) {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(7500)]),
    redirect: 'error', credentials: 'omit'
  })
  if (!response.ok || !response.body) throw new Error('检索服务不可用')
  const decoder = new TextDecoder()
  let text = ''
  for await (const chunk of response.body) {
    text += decoder.decode(chunk, { stream: true })
    if (text.length > 2_000_000) throw new Error('检索结果过大')
  }
  return text + decoder.decode()
}

function plain(value: unknown) {
  return typeof value === 'string' ? value.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ')
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim() : ''
}

const xml = new XMLParser({ parseTagValue: false, isArray: name => name === 'item' })
async function feed(url: string, signal: AbortSignal, plan: SearchPlan, now: Date) {
  const raw = await download(url, signal)
  if (!/<rss\b/i.test(raw) || /<!DOCTYPE|<!ENTITY/i.test(raw)) return []
  const items = xml.parse(raw)?.rss?.channel?.item
  if (!Array.isArray(items)) return []
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  const end = plan.period === 'yesterday' ? start.getTime() : now.getTime() + 60_000
  if (plan.period === 'yesterday') start.setDate(start.getDate() - 1)
  else if (plan.period === 'week') start.setDate(start.getDate() - 6)
  const results: SearchHit[] = []
  for (const item of items) {
    const link = URL.parse(plain(item?.link))
    if (!link || !/^https?:$/.test(link.protocol) || link.username || link.password || link.href.length > 2500) continue
    const publisher = plain(item.source)
    let title = plain(item.title).slice(0, 180)
    if (publisher && title.endsWith(` - ${publisher}`)) title = title.slice(0, -publisher.length - 3)
    if (!title) continue
    const snippet = plain(item.description).slice(0, 360)
    let published: string | undefined
    if (plan.kind !== 'web') {
      const date = new Date(plain(item.pubDate))
      if (!(date.getTime() >= start.getTime() && date.getTime() < end)) continue
      published = localTime(date)
    }
    const source = publisher || (link.hostname.endsWith('.chinanews.com.cn') ? '中国新闻网' : link.hostname)
    results.push({ title, source, published, url: link.href, snippet: snippet.startsWith(title) ? '' : snippet })
  }
  return results
}

// A live ranking is evidence of current interest, not the publication date.
async function trends(signal: AbortSignal): Promise<SearchHit[]> {
  const html = await download('https://top.baidu.com/board?tab=realtime', signal)
  const data = html.match(/<!--s-data:([\s\S]*?)-->/)?.[1]
  if (!data) return []
  const items = JSON.parse(data)?.data?.cards?.[0]?.content
  if (!Array.isArray(items)) return []
  return items.slice(0, 10).flatMap((item, i) => {
    const title = plain(item?.query).slice(0, 150)
    if (!title) return []
    return [{ title, source: `百度热搜 · 榜单第 ${i + 1} 项`, snippet: plain(item.desc).slice(0, 300),
      url: `https://www.baidu.com/s?wd=${encodeURIComponent(title)}` }]
  })
}

export class SearchUnavailable extends Error {}

export async function searchWeb(plan: SearchPlan, signal: AbortSignal, now: Date) {
  const query = plan.query
  if (query.length > 180 || /[\r\n]|https?:\/\/|\S+@\S+|密码|密钥|验证码|api[-_ ]?key|bearer\s|sk-[\w-]{10,}/i.test(query)) {
    throw new Error('为避免发送敏感信息，请只输入简短的公开搜索关键词，或关闭联网。')
  }
  const feeds: Promise<SearchHit[]>[] = []
  if (plan.kind === 'web') {
    feeds.push(feed(`https://www.bing.com/search?q=${encodeURIComponent(query)}&format=rss`, signal, plan, now))
  } else if (plan.kind === 'headlines' && plan.period === 'today') {
    feeds.push(feed('https://www.chinanews.com.cn/rss/importnews.xml', signal, plan, now), trends(signal))
  } else {
    const range = plan.period === 'week' ? '7d' : plan.period === 'yesterday' ? '2d' : '1d'
    const term = plan.kind === 'headlines' ? '要闻' : query
    feeds.push(feed(`https://news.google.com/rss/search?q=${encodeURIComponent(`${term} when:${range}`)}&hl=zh-CN&gl=CN&ceid=CN:zh-Hans`, signal, plan, now))
    feeds.push(feed('https://www.chinanews.com.cn/rss/scroll-news.xml', signal, plan, now)
      .then(items => items.filter(item => (item.title + item.snippet).toLowerCase().includes(term.toLowerCase()))))
  }
  const completed = await Promise.allSettled(feeds)
  signal.throwIfAborted()
  const groups = completed.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
  const seen = new Set<string>()
  const hits: SearchHit[] = []
  for (let i = 0; i < Math.max(0, ...groups.map(group => group.length)) && hits.length < 8; i++) {
    for (const group of groups) {
      const hit = group[i]
      if (!hit) continue
      const key = hit.title.toLowerCase().replace(/[\s\p{P}]/gu, '')
      if (!key || seen.has(key) || seen.has(hit.url)) continue
      seen.add(key)
      seen.add(hit.url)
      hits.push(hit)
      if (hits.length === 8) break
    }
  }
  if (!hits.length) throw new SearchUnavailable(groups.length
    ? '未检索到符合条件的结果，请更换关键词或稍后重试。'
    : '暂时无法连接检索服务，请检查网络后重试。')
  return hits
}

const escape = (value: string) => value.replace(/[\\`*_[\]<>!#|~]/g, '\\$&')
export function references(hits: SearchHit[], start: number, details: boolean) {
  return hits.map((hit, i) => {
    const label = escape(hit.title)
    const meta = [escape(hit.source), hit.published].filter(Boolean).join(' · ')
    const snippet = details && hit.snippet ? `\n${escape(hit.snippet.slice(0, 140))}${hit.snippet.length > 140 ? '…' : ''}` : ''
    return `\\[${i + start}\\] [${label}](<${hit.url}>)\n${meta}${snippet}`
  }).join('\n\n')
}
