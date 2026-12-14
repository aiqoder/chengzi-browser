/**
 * Turns a raw Chrome trace into the handful of insights a coding agent can act
 * on, mirroring chrome-devtools-mcp's performance_analyze_insight without the
 * Lighthouse dependency. Every number here comes from real trace events.
 */

export interface Insight {
  id: string
  title: string
  detail: string
  severity: 'error' | 'warn' | 'info'
  ms?: number
}

export interface TraceAnalysis {
  insights: Insight[]
  summary: {
    durationMs: number
    events: number
    tasks: number
    longTasks: number
    layoutCount: number
    styleRecalcs: number
    scriptMs: number
    layoutMs: number
    paintMs: number
    idleMs: number
    gcMs: number
    documents: number
    frames: number
    lcpMs?: number
    clsScore?: number
    lcpElement?: string
    shiftCount?: number
  }
}

type Event = { name?: string; ph?: string; ts?: number; dur?: number; pid?: number; tid?: number; cat?: string; args?: any; id?: string }

const ms = (value: number) => Math.round(value) / 1000

export function analyzeTrace(events: Event[]): TraceAnalysis {
  const insights: Insight[] = []
  const complete = events.filter(event => event.ph === 'X' && typeof event.dur === 'number')
  // ts 是微秒级的单调时钟，不同进程/线程起点不同，全量求最值会得到荒谬的跨度。
  // 只统计主线程任务事件（RunTask），它们的 ts 在同一时间基上。
  const tasksAll = complete.filter(event => event.name === 'RunTask' && event.dur)
  const firstTs = tasksAll.length ? Math.min(...tasksAll.map(event => event.ts as number)) : 0
  const lastTs = tasksAll.length
    ? Math.max(...tasksAll.map(event => (event.ts ?? 0) + (event.dur ?? 0)))
    : 0
  const duration = Math.max(0, lastTs - firstTs)

  // ---- 主线程任务 ----
  const tasks = tasksAll
  const mainThread = new Map<string, number>()
  for (const task of tasks) {
    const key = `${task.pid}:${task.tid}`
    mainThread.set(key, (mainThread.get(key) ?? 0) + (task.dur ?? 0))
  }
  const busiest = [...mainThread.entries()].sort((a, b) => b[1] - a[1])[0]
  const longTasks = tasks.filter(event => (event.dur ?? 0) > 50_000)
  const totalTask = tasks.reduce((sum, event) => sum + (event.dur ?? 0), 0)
  const longest = tasks.reduce((max, event) => Math.max(max, event.dur ?? 0), 0)

  if (longTasks.length) {
    const worst = longTasks.reduce((a, b) => (a.dur ?? 0) > (b.dur ?? 0) ? a : b)
    insights.push({
      id: 'long-tasks',
      title: '主线程存在长任务',
      severity: longTasks.length > 5 ? 'error' : 'warn',
      ms: ms(worst.dur ?? 0),
      detail: `${longTasks.length} 个任务超过 50ms，最长 ${ms(worst.dur ?? 0)}ms。长任务会阻塞输入响应，考虑拆分或移到 Web Worker`
    })
  }
  if (longest > 200_000) {
    insights.push({
      id: 'blocking',
      title: '有超过 200ms 的阻塞任务',
      severity: 'error',
      ms: ms(longest),
      detail: '单次任务超过 200ms，用户点击到画面更新之间会有明显延迟'
    })
  }

  // ---- 分类耗时 ----
  const sumBy = (names: string[]) => complete
    .filter(event => names.includes(event.name ?? ''))
    .reduce((sum, event) => sum + (event.dur ?? 0), 0)
  const script = sumBy(['EvaluateScript', 'FunctionCall', 'v8.run', 'v8.compile', 'v8.callFunction'])
  const layout = sumBy(['Layout', 'UpdateLayoutTree', 'RecalculateStyles'])
  const paint = sumBy(['Paint', 'PrePaint', 'PaintImage', 'CompositeLayers', 'RasterTask'])
  const gc = sumBy(['MinorGC', 'MajorGC', 'BlinkGC.AtomicPhase', 'V8.GCFinalizeMC', 'V8.GCScavenger'])
  const layoutCount = complete.filter(event => event.name === 'Layout').length
  const styleRecalcs = complete.filter(event => event.name === 'UpdateLayoutTree' || event.name === 'RecalculateStyles').length

  if (layout > 100_000) {
    insights.push({
      id: 'layout-thrash',
      title: '布局耗时偏高',
      severity: layout > 300_000 ? 'error' : 'warn',
      ms: ms(layout),
      detail: `${layoutCount} 次 Layout、${styleRecalcs} 次样式重算，共 ${ms(layout)}ms。常见原因是读写布局属性交替（forced reflow）或 DOM 规模过大`
    })
  }
  if (styleRecalcs > 300) {
    insights.push({
      id: 'style-recalc',
      title: '样式重算次数过多',
      severity: 'warn',
      ms: ms(layout),
      detail: `${styleRecalcs} 次样式重算，选择器过于复杂或 class 频繁切换会导致`
    })
  }
  if (gc > 100_000) {
    insights.push({
      id: 'gc-pressure',
      title: '垃圾回收占用明显',
      severity: 'warn',
      ms: ms(gc),
      detail: `GC 共 ${ms(gc)}ms，可能存在频繁的临时对象分配`
    })
  }
  if (paint > 200_000) {
    insights.push({
      id: 'paint-heavy',
      title: '绘制耗时偏高',
      severity: 'warn',
      ms: ms(paint),
      detail: `绘制与合成共 ${ms(paint)}ms，检查大面积重绘、阴影与滤镜`
    })
  }

  // ---- 网络与文档 ----
  const documents = events.filter(event => event.name === 'navigationStart' || event.name === 'TracingStartedInBrowser').length
  const resources = complete.filter(event => event.name === 'ResourceSendRequest' || event.name === 'ResourceFinish')
  const slowRequests = complete
    .filter(event => event.name === 'ResourceFinish' && (event.args?.data?.finishTime || 0) > 0)
  if (resources.length > 300) {
    insights.push({
      id: 'many-requests',
      title: '请求数量偏多',
      severity: 'info',
      detail: `${resources.length} 个网络事件，考虑合并或延迟加载`
    })
  }

  // ---- Core Web Vitals ----
  let lcpMs: number | undefined
  let lcpElement = ''
  const paints = events.filter(event => event.name === 'LargestContentfulPaint' || event.name === 'largestContentfulPaint::Candidate')
  for (const event of paints) {
    const value = event.args?.data?.size ?? event.args?.data?.candidate?.size
    const time = event.args?.data?.renderTime ?? event.args?.data?.candidate?.renderTime ?? event.ts
    if (typeof time === 'number' && (!lcpMs || time > lcpMs)) {
      lcpMs = time
      const node = event.args?.data?.nodeName ?? event.args?.data?.candidate?.nodeName
      if (node) lcpElement = String(node).slice(0, 80)
    }
    if (value === undefined && typeof event.ts === 'number' && (!lcpMs || event.ts > lcpMs)) lcpMs = event.ts
  }
  let clsScore = 0
  let shiftCount = 0
  for (const event of events) {
    if (event.name !== 'LayoutShift') continue
    shiftCount++
    const score = event.args?.data?.score ?? event.args?.score
    if (typeof score === 'number' && !event.args?.data?.hadRecentInput) clsScore += score
  }
  if (lcpMs) {
    insights.push({
      id: 'lcp',
      title: '最大内容绘制',
      severity: lcpMs > 4000 ? 'error' : lcpMs > 2500 ? 'warn' : 'info',
      ms: ms(lcpMs),
      detail: `${ms(lcpMs)}ms${lcpElement ? `，元素 ${lcpElement}` : ''}。超过 2500ms 需要优化首屏关键资源`
    })
  }
  if (clsScore > 0.01) {
    insights.push({
      id: 'cls',
      title: '累计布局偏移',
      severity: clsScore > 0.25 ? 'error' : clsScore > 0.1 ? 'warn' : 'info',
      detail: `CLS ${clsScore.toFixed(3)}（${shiftCount} 次偏移）。为图片和广告位预留尺寸可以降低`
    })
  }

  if (!insights.length) {
    insights.push({
      id: 'healthy',
      title: '没有发现明显性能问题',
      severity: 'info',
      detail: `追踪了 ${events.length} 个事件，主线程任务 ${tasks.length} 个，无长任务`
    })
  }

  return {
    insights,
    summary: {
      durationMs: ms(duration),
      events: events.length,
      tasks: tasks.length,
      longTasks: longTasks.length,
      layoutCount,
      styleRecalcs,
      scriptMs: ms(script),
      layoutMs: ms(layout),
      paintMs: ms(paint),
      gcMs: ms(gc),
      idleMs: ms(Math.max(0, duration - totalTask)),
      documents,
      frames: busiest ? Number(busiest[0].split(':')[1]) : 0,
      lcpMs: lcpMs ? ms(lcpMs) : undefined,
      lcpElement: lcpElement || undefined,
      clsScore: clsScore || undefined,
      shiftCount: shiftCount || undefined
    }
  }
}
