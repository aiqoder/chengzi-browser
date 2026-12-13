import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { ChatEvent, Page, Tab, TimelineStep } from '../shared/types'
import type { Browser } from './browser'
import type { Policy } from './permissions'
import { runPageCommand } from './agent-page'
import { httpUrl } from './browser-store'

const names = {
  get: '读取网页', snapshot: '查看网页快照', elements: '查找页面控件', inspect: '检查元素',
  click: '点击控件', fill: '填写字段', select: '选择选项', scroll: '滚动网页',
  diagnostics: '分析加载与控制台', media: '识别媒体', download: '发起媒体下载',
  screenshot: '保存网页截图', open: '打开任务标签'
}
export const browserInput = z.object({
  action: z.enum(Object.keys(names) as [keyof typeof names, ...(keyof typeof names)[]]),
  target: z.string().max(2048).optional(),
  value: z.string().max(1000).optional()
})
type Input = z.infer<typeof browserInput>
export const browserHelp = `浏览器操作，每次一个 action。get 的 target 为 title、url（仅站点）、text 或 selection；snapshot 读取正文。
elements 列出视口控件，可用 target 按名称搜索整页；media 查询音视频。两者产生新 ref，替换旧引用。inspect、click、fill、select、download 的 target 必须是最新 ref。inspect 查看样式和选项，fill 的 value 是普通文本，select 的 value 是选项名称。
scroll 的 target 为 up/down/top/bottom。diagnostics 查看加载性能、请求类型、分片线索和控制台错误计数。screenshot 仅保存可见区域到用户选择的位置。download 仅对 media 返回的 direct 媒体发起下载，不代表已保存。open 的 target 是用户要求打开的完整 HTTP(S) 地址，切到新任务标签。`

/** One serial browser lane per turn, shared by CodeMode and native tool calls. */
export function createBrowserAgent(
  browser: Browser, tab: Tab, policy: Policy, owners: Set<string>, id: string,
  signal: AbortSignal, send: (event: ChatEvent) => void
) {
  let tabId = tab.id
  const target = () => browser.agentTarget(tabId, tab.profile)
  let bound = target()
  let release: (() => void) | undefined
  let lastPage: Page | undefined
  let queue = Promise.resolve()
  let closed = false
  let cancelled = false
  let calls = 0
  let changes = 0

  function acquire() {
    if (release) return
    if (owners.has(tabId)) throw new Error('标签正在被其他会话使用，请稍后重试')
    release = browser.protect([tabId])
    owners.add(tabId)
  }
  function unlock() {
    if (release) {
      release()
      owners.delete(tabId)
      release = undefined
    }
  }
  function check(abort: AbortSignal) {
    abort.throwIfAborted()
    if (closed || cancelled) throw new Error('操作已取消，不要重试')
    const live = target()
    if (bound.wc !== live.wc || bound.revision !== live.revision || bound.url !== live.url) {
      throw new Error('页面已变化，请在目标网页重新发起任务')
    }
    return live
  }
  async function settle(abort: AbortSignal, previousOrigin?: string) {
    const until = Date.now() + 12_000
    while (true) {
      abort.throwIfAborted()
      const live = target()
      if (live.ready) {
        if (previousOrigin && (bound.wc !== live.wc || new URL(live.url).origin !== previousOrigin)) {
          throw new Error('页面已跳转到其他站点，请用户核对后重新发起任务')
        }
        bound = live
        return
      }
      if (Date.now() > until) throw new Error('等待网页加载超时，请核对页面后重试')
      await delay(120, undefined, { signal: abort })
    }
  }
  function cancel(): never {
    cancelled = true
    throw new Error('用户已取消操作，停止当前任务')
  }
  async function confirm(origin: string, detail: string, abort: AbortSignal) {
    if (++changes > 12) throw new Error('本轮页面操作次数已达上限')
    if (!await browser.confirmAgent(origin, detail, abort)) cancel()
    check(abort)
  }

  async function execute({ action, target: arg = '', value = '' }: Input, abort: AbortSignal, parent?: string) {
    if (parent) {
      if (!lastPage || (action !== 'get' && action !== 'snapshot')) throw new Error('子任务只能查看主任务已读取的正文')
    } else {
      acquire()
      const live = check(abort)
      if (action !== 'open' && !live.ready) throw new Error('请先打开网页并等待加载完成')
    }
    if (action === 'open') {
      const url = httpUrl(arg)
      if (!url) throw new Error('请提供有效的 HTTP(S) 地址')
      if (!policy.settings.navigation || !policy.settings.newTab) throw new Error('当前策略禁止打开新标签')
      await confirm('新标签页', `打开并查看 ${url}`, abort)
      const next = browser.openAgentTab(url, tab.profile)
      unlock()
      tabId = next
      lastPage = undefined
      acquire()
      await settle(abort)
      return { opened: true, origin: new URL(bound.url).origin }
    }
    if (action === 'get' || action === 'snapshot') {
      if (action === 'get' && !['title', 'url', 'text', 'selection'].includes(arg)) throw new Error('未知的网页字段')
      if (!parent) {
        const page = await browser.read(tabId, bound.url)
        check(abort)
        lastPage = { ...page, url: new URL(page.url).origin }
      }
      if (!lastPage) throw new Error('尚未读取网页')
      if (action === 'snapshot') return { title: lastPage.title, url: lastPage.url, text: lastPage.text }
      if (arg === 'selection' && !lastPage.selection) throw new Error('请先在网页中选中文字')
      return lastPage[arg as keyof Page]
    }
    const wc = bound.wc
    if (!wc) throw new Error('尚未打开网页')
    if (action === 'screenshot') {
      if (!await browser.saveAgentScreenshot(wc, () => { check(abort) })) cancel()
      return { saved: true, format: 'PNG' }
    }
    if (action === 'scroll' && !['down', 'up', 'top', 'bottom'].includes(arg)) throw new Error('请选择滚动方向')
    const interactive = ['click', 'fill', 'select', 'download'].includes(action)
    if (interactive && (!policy.settings.navigation || !policy.settings.newTab)) {
      throw new Error('当前策略禁止网页交互')
    }
    if (['fill', 'select'].includes(action) && !value) throw new Error('请提供 value')
    const invoke = async (preview: boolean) => {
      check(abort)
      const reply = await runPageCommand(wc, {
        action, argument: arg, value, turn: id, expected: bound.url, preview, expires: Date.now() + 8000
      })
      abort.throwIfAborted()
      if (reply.error) throw new Error(reply.error)
      return reply
    }
    const origin = new URL(bound.url).origin
    if (interactive) {
      const preview = await invoke(true)
      check(abort)
      if (!preview.confirmation) throw new Error('无法确认操作对象')
      await confirm(origin, preview.confirmation, abort)
    }
    if (interactive || action === 'scroll') lastPage = undefined
    const reply = await invoke(false)
    if (interactive && action !== 'download') {
      await delay(200, undefined, { signal: abort })
      await settle(abort, origin)
    }
    const live = check(abort)
    if (action === 'download') {
      const url = httpUrl(reply.download)
      if (!url) throw new Error('媒体链接不可用')
      wc.downloadURL(url)
      return { requested: true, status: '请在系统对话框中保存，并在下载记录中核对结果' }
    }
    if (action === 'diagnostics') return { page: reply.data, console: live.consoleCounts }
    return reply.data
  }

  async function traced(input: Input, abort: AbortSignal, parent?: string) {
    abort.throwIfAborted()
    if (closed || cancelled || ++calls > 60) throw new Error('浏览器任务已停止或达到调用上限')
    const step: TimelineStep = {
      id: randomUUID(), parent, title: names[input.action], started: Date.now(), status: 'running',
      args: input.action === 'open' ? URL.parse(input.target ?? '')?.origin ?? '' : (input.target ?? '').slice(0, 100)
    }
    send({ id, type: 'timeline', step: { ...step } })
    try {
      const data = await execute(input, abort, parent)
      abort.throwIfAborted()
      step.status = 'done'
      const result = data as { items?: unknown[]; page?: { observedResources: number }; console?: { errors: number } }
      if (result.items) step.result = `${result.items.length} 个结果`
      else if (result.page) step.result = `${result.page.observedResources} 个资源 · ${result.console?.errors ?? 0} 个控制台错误`
      else if (input.action === 'download') step.result = '已请求下载，请在下载记录中查看'
      else if (input.action === 'click') step.result = '已点击，需核对页面变化'
      else if (input.action === 'get' || input.action === 'snapshot') step.result = `${JSON.stringify(data).length} 字符`
      else step.result = '已执行'
      return data
    } catch (error) {
      step.status = abort.aborted || cancelled ? 'cancelled' : 'failed'
      step.result = abort.aborted ? '已停止' : error instanceof Error ? error.message.slice(0, 200) : '网页操作失败'
      throw new Error(step.result)
    } finally {
      step.duration = Date.now() - step.started
      send({ id, type: 'timeline', step })
    }
  }
  return {
    run(args: unknown, outer = signal, parent?: string) {
      const parsed = browserInput.safeParse(args)
      if (!parsed.success) return Promise.reject(new Error('未知操作或参数格式错误，请检查 action、target、value'))
      const abort = AbortSignal.any([signal, outer])
      const pending = queue.then(() => traced(parsed.data, abort, parent))
      queue = pending.then(() => {}, () => {})
      return pending
    },
    close() { closed = true; unlock() }
  }
}

export type BrowserAgent = ReturnType<typeof createBrowserAgent>
