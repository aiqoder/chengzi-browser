import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { WebContents } from 'electron'
import { withTimeout } from './with-timeout'

export interface NetworkEntry {
  id: string
  requestId: string
  method: string
  url: string
  type: string
  status?: number
  statusText?: string
  mime?: string
  started: number
  ended?: number
  ms?: number
  bytes?: number
  failed?: string
  fromCache?: boolean
  requestHeaders?: Record<string, string>
  responseHeaders?: Record<string, string>
  postData?: string
}

export interface ConsoleEntry {
  id: number
  level: string
  text: string
  url?: string
  line?: number
  column?: number
  time: number
  stack?: string[]
}

export interface DialogState {
  type: string
  message: string
  defaultValue?: string
  opened: boolean
}

export interface LogpointSpec {
  url: string
  line: number
  column?: number
  expression: string
}

export interface LogpointResult extends LogpointSpec {
  bound: number
  locations: string[]
  notice?: string
}

export interface Frame {
  data: string
  time: number
}

const limit = 2000
const clip = (value: string, size = 2000) => value.length > size ? `${value.slice(0, size)}…（已截断）` : value

/**
 * One CDP session per Agent-bound tab. Attaching is what unlocks what a normal
 * WebContents cannot give us: response bodies, full console arguments, real
 * keyboard/mouse input, JS dialog interception, emulation, file inputs, heap
 * snapshots, logpoints, screencast and performance traces.
 * Everything stays in the main process; the model only sees the JSON we build.
 */
export class CdpSession {
  private readonly dbg: Electron.Debugger
  private readonly onMessage = (_event: Electron.Event, method: string, params: any) => this.handle(method, params)
  private attached = false
  private disposed = false
  private requests: NetworkEntry[] = []
  private byRequestId = new Map<string, NetworkEntry>()
  private consoles: ConsoleEntry[] = []
  private dialogs: DialogState[] = []
  private serial = 0
  private bodies = new Map<string, { text: string; base64: boolean }>()
  private scripts: { scriptId: string; url: string; sourceMapURL?: string }[] = []
  private heap: { chunks: string[]; started: number } | null = null
  private trace: { events: unknown[]; started: number; done: boolean } | null = null
  private cast: { frames: Frame[]; dropped: number; started: number; acking: boolean } | null = null
  private debuggerEnabled = false

  constructor(private readonly wc: WebContents) {
    this.dbg = wc.debugger
  }

  async attach(): Promise<void> {
    if (this.attached) return
    if (this.disposed || this.wc.isDestroyed()) throw new Error('网页已关闭，无法连接调试通道')
    if (!this.dbg.isAttached()) {
      this.dbg.attach('1.3')
      this.attached = true
    }
    this.dbg.on('message', this.onMessage)
    // DevTools 打开或页面关闭都会 detach；之后的命令一律按「页面已变化」处理。
    this.dbg.once('detach', () => { this.attached = false })
    // 域启用失败不应让整个会话不可用：某个域在特定页面状态下会挂起或
    // 报错（例如页面还在加载时 Runtime.enable 可能长时间不返回），
    // 这里逐个限时，超时就跳过，后续命令会自己再触发。
    await Promise.all([
      'Network.enable', 'Runtime.enable', 'Page.enable', 'Log.enable', 'DOM.enable', 'Performance.enable'
    ].map(method => Promise.race([
      this.dbg.sendCommand(method).catch(() => undefined),
      delay(3000).then(() => undefined)
    ])))
  }

  private handle(method: string, params: any) {
    if (this.disposed) return
    switch (method) {
      case 'Network.requestWillBeSent': {
        const entry: NetworkEntry = {
          id: `${this.serial++}`,
          requestId: params.requestId,
          method: params.request?.method ?? 'GET',
          url: params.request?.url ?? '',
          type: params.type ?? 'Other',
          started: Date.now(),
          requestHeaders: params.request?.headers,
          postData: params.request?.postData
        }
        this.byRequestId.set(params.requestId, entry)
        this.requests.push(entry)
        if (this.requests.length > limit) {
          const dropped = this.requests.shift()
          if (dropped) this.byRequestId.delete(dropped.requestId)
        }
        break
      }
      case 'Network.responseReceived': {
        const entry = this.byRequestId.get(params.requestId)
        if (!entry) break
        entry.status = params.response?.status
        entry.statusText = params.response?.statusText
        entry.mime = params.response?.mimeType
        entry.responseHeaders = params.response?.headers
        entry.fromCache = params.response?.fromDiskCache === true || params.response?.fromMemoryCache === true
        break
      }
      case 'Network.loadingFinished': {
        const entry = this.byRequestId.get(params.requestId)
        if (!entry) break
        entry.ended = Date.now()
        entry.ms = entry.ended - entry.started
        entry.bytes = params.encodedDataLength
        break
      }
      case 'Network.loadingFailed': {
        const entry = this.byRequestId.get(params.requestId)
        if (!entry) break
        entry.ended = Date.now()
        entry.ms = entry.ended - entry.started
        entry.failed = params.errorText ?? '失败'
        break
      }
      case 'Runtime.consoleAPICalled': {
        const text = (params.args ?? []).map((arg: any) =>
          typeof arg.value === 'string' ? arg.value
            : arg.value !== undefined ? JSON.stringify(arg.value)
            : arg.description ?? arg.type).join(' ')
        this.pushConsole(params.type, text, params.stackTrace?.callFrames?.[0], params.stackTrace?.callFrames)
        break
      }
      case 'Runtime.exceptionThrown': {
        const detail = params.exceptionDetails
        this.pushConsole('error', detail?.exception?.description ?? detail?.text ?? '脚本异常',
          detail ? { url: detail.url, lineNumber: detail.lineNumber + 1, columnNumber: detail.columnNumber } : undefined,
          detail?.stackTrace?.callFrames)
        break
      }
      case 'Log.entryAdded': {
        const entry = params.entry
        this.pushConsole(entry.level ?? 'info', entry.text ?? '',
          entry.url ? { url: entry.url, lineNumber: entry.lineNumber } : undefined)
        break
      }
      case 'Page.javascriptDialogOpening': {
        this.dialogs.push({
          type: params.type, message: params.message ?? '',
          defaultValue: params.defaultPrompt, opened: true
        })
        break
      }
      case 'Debugger.scriptParsed': {
        if (!params.url) break
        this.scripts.push({ scriptId: params.scriptId, url: params.url, sourceMapURL: params.sourceMapURL })
        if (this.scripts.length > 5000) this.scripts.shift()
        break
      }
      case 'HeapProfiler.addHeapSnapshotChunk': {
        if (this.heap) this.heap.chunks.push(params.chunk ?? '')
        break
      }
      case 'Tracing.dataCollected': {
        if (this.trace && Array.isArray(params.value)) this.trace.events.push(...params.value)
        break
      }
      case 'Tracing.tracingComplete': {
        if (this.trace) this.trace.done = true
        break
      }
      case 'Page.screencastFrame': {
        const cast = this.cast
        if (!cast) break
        if (cast.frames.length < 600) {
          cast.frames.push({ data: params.data, time: Math.round((params.metadata?.timestamp ?? Date.now() / 1000) * 1000) })
        } else cast.dropped++
        // 不回 ack 页面就不再送新帧
        if (!cast.acking) {
          cast.acking = true
          this.send('Page.screencastFrameAck', { sessionId: params.sessionId })
            .catch(() => undefined)
            .finally(() => { if (this.cast) this.cast.acking = false })
        }
        break
      }
      default:
        break
    }
  }

  private pushConsole(
    level: string, text: string,
    where?: { url?: string; lineNumber?: number; columnNumber?: number },
    frames?: { url?: string; lineNumber?: number; functionName?: string }[]
  ) {
    this.consoles.push({
      id: this.consoles.length + 1,
      level, text: clip(text), url: where?.url, line: where?.lineNumber, column: where?.columnNumber,
      time: Date.now(),
      stack: frames?.slice(0, 12).map(frame =>
        `${frame.functionName || '(anonymous)'} @ ${frame.url || '?'}:${(frame.lineNumber ?? 0) + 1}`)
    })
    if (this.consoles.length > limit) this.consoles.shift()
  }

  private async send(method: string, params?: any, timeoutMs = 20_000, signal?: AbortSignal): Promise<any> {
    if (this.disposed || this.wc.isDestroyed()) throw new Error('网页已关闭')
    if (!this.dbg.isAttached()) throw new Error('调试通道已断开，请重新加载页面')
    // CDP 在页面被对话框、断点或导航阻塞时会永不回包，必须限时
    const call = () => this.dbg.sendCommand(method, params)
    if (!timeoutMs) return call()
    return withTimeout(call, timeoutMs,
      `${method} 超时（${timeoutMs}ms）。页面可能被对话框、断点或导航阻塞`, signal)
  }

  // ---------- 网络 ----------

  network(filter?: {
    urlContains?: string; type?: string; limit?: number; onlyErrors?: boolean; types?: string[]
  }) {
    const needle = filter?.urlContains?.toLowerCase()
    const types = new Set((filter?.types ?? []).map(item => item.toLowerCase()))
    const single = filter?.type?.toLowerCase()
    const rows = this.requests.filter(entry =>
      (!needle || entry.url.toLowerCase().includes(needle)) &&
      (!single || entry.type.toLowerCase() === single) &&
      (!types.size || types.has(entry.type.toLowerCase())) &&
      (!filter?.onlyErrors || (entry.status ?? 0) >= 400 || !!entry.failed))
    const size = Math.min(500, Math.max(1, filter?.limit ?? 50))
    return {
      total: rows.length,
      shown: Math.min(size, rows.length),
      items: rows.slice(-size).map(entry => ({
        id: entry.id, method: entry.method, url: clip(entry.url, 400), type: entry.type,
        status: entry.status, statusText: entry.statusText, mime: entry.mime,
        ms: entry.ms, bytes: entry.bytes, failed: entry.failed, fromCache: entry.fromCache
      }))
    }
  }

  async request(id: string, withBody: boolean) {
    const entry = this.requests.find(item => item.id === id)
    if (!entry) throw new Error(`没有 id 为 ${id} 的请求，请先用 network 列表查看`)
    const result: Record<string, unknown> = {
      id: entry.id, method: entry.method, url: entry.url, type: entry.type,
      status: entry.status, statusText: entry.statusText, mime: entry.mime,
      started: new Date(entry.started).toISOString(), ms: entry.ms, bytes: entry.bytes,
      failed: entry.failed, fromCache: entry.fromCache,
      requestHeaders: entry.requestHeaders, responseHeaders: entry.responseHeaders,
      postData: entry.postData ? clip(entry.postData, 4000) : undefined
    }
    if (!withBody) return result
    const cached = this.bodies.get(id)
    if (cached) {
      result.body = clip(cached.text, 20_000)
      result.base64 = cached.base64
      return result
    }
    try {
      const body = await this.send('Network.getResponseBody', { requestId: entry.requestId })
      const text = typeof body?.body === 'string' ? body.body : ''
      const base64 = body?.base64Encoded === true
      this.bodies.set(id, { text, base64 })
      if (this.bodies.size > 40) this.bodies.delete(this.bodies.keys().next().value as string)
      return {
        ...result,
        body: clip(text, base64 ? 2000 : 20_000),
        base64,
        notice: base64 ? '二进制响应，body 为 base64' : undefined
      }
    } catch {
      return { ...result, body: null, notice: '响应体已被浏览器丢弃（可能是重定向、缓存命中或流式响应）' }
    }
  }

  async setExtraHeaders(headers: Record<string, string> | null) {
    await this.send('Network.setExtraHTTPHeaders', { headers: headers ?? {} })
    return { headers: headers ?? {} }
  }

  // ---------- 控制台 ----------

  consoleMessages(filter?: { level?: string; types?: string[]; limit?: number; clear?: boolean; id?: number }) {
    if (filter?.id !== undefined) {
      const found = this.consoles.find(item => item.id === filter.id)
      if (!found) throw new Error(`没有 id 为 ${filter.id} 的控制台消息`)
      return { item: found }
    }
    const level = filter?.level?.toLowerCase()
    const types = new Set((filter?.types ?? []).map(item => item.toLowerCase()))
    const rows = this.consoles.filter(item =>
      (!level || item.level.toLowerCase() === level) &&
      (!types.size || types.has(item.level.toLowerCase())))
    const size = Math.min(500, Math.max(1, filter?.limit ?? 50))
    const items = rows.slice(-size)
    if (filter?.clear) this.consoles = []
    return { total: rows.length, shown: items.length, items }
  }

  // ---------- 对话框 ----------

  pendingDialog() {
    const open = this.dialogs.filter(item => item.opened).at(-1)
    return open ? { ...open } : null
  }

  /** CDP 会挂住页面直到这里给出回答，不调用则页面一直卡着。 */
  async resolveDialog(accept: boolean, promptText?: string) {
    const open = this.dialogs.filter(item => item.opened).at(-1)
    if (!open) throw new Error('当前没有待处理的对话框')
    await this.send('Page.handleJavaScriptDialog', {
      accept,
      ...(open.type === 'prompt' ? { promptText: promptText ?? open.defaultValue ?? '' } : {})
    })
    open.opened = false
    return { type: open.type, message: open.message, accept }
  }

  /** 页面被弹窗挂住时，后续命令都会超时；提前给出可操作的提示。 */
  blockedBy() {
    const open = this.dialogs.filter(item => item.opened).at(-1)
    return open ? `${open.type} 对话框阻塞了页面：「${open.message}」。先用 dialog(accept) 或 dialog(dismiss) 处理` : ''
  }

  // ---------- 脚本执行 ----------

  async evaluate(expression: string, options: {
    awaitPromise: boolean; returnByValue: boolean; timeoutMs: number; args?: string[]
  }) {
    const args = options.args ?? []
    // 带参脚本作为函数体执行。换行避免末尾的 // 注释吞掉包装代码。
    const source = args.length
      ? `(${options.awaitPromise ? 'async ' : ''}function() {\n${expression}\n}).apply(null, ${JSON.stringify(args)})`
      : expression
    // replMode 支持顶层 await，但返回值本身是 Promise 时，直接按值取回会得到 {}。
    // 先拿句柄再等待或序列化，任何情况下都不重跑用户脚本。
    const objectGroup = randomUUID()
    try {
      let response = await this.send('Runtime.evaluate', {
        expression: source, objectGroup, returnByValue: false,
        awaitPromise: options.awaitPromise, userGesture: true, timeout: options.timeoutMs, replMode: true
      }, options.timeoutMs)
      const remote = response.result
      if (!response.exceptionDetails && remote?.objectId) {
        if (remote.subtype === 'promise' && options.awaitPromise) {
          response = await this.send('Runtime.awaitPromise', {
            promiseObjectId: remote.objectId, returnByValue: options.returnByValue
          }, options.timeoutMs)
        } else if (options.returnByValue) {
          response = await this.send('Runtime.callFunctionOn', {
            objectId: remote.objectId, functionDeclaration: 'function () { return this }',
            objectGroup, returnByValue: true
          }, options.timeoutMs)
        }
      }
      if (response.exceptionDetails) {
        const detail = response.exceptionDetails
        const message = detail.exception?.description ?? detail.exception?.value ?? detail.text ?? '脚本异常'
        // CDP 位置从 0 开始，带参时减去函数包装占用的一行。
        const position = detail.exception?.className === 'SyntaxError' &&
          Number.isInteger(detail.lineNumber) && Number.isInteger(detail.columnNumber)
          ? `第 ${Math.max(1, detail.lineNumber + (args.length ? 0 : 1))} 行第 ${detail.columnNumber + 1} 列：` : ''
        throw new Error(clip(position + message, 1600))
      }
      const result = response.result
      if (!result || result.type === 'undefined') return { value: undefined }
      const value = options.returnByValue ? result.unserializableValue ?? result.value : result.description ?? result.value
      return { value, type: result.type }
    } finally {
      await this.send('Runtime.releaseObjectGroup', { objectGroup }, 1000).catch(() => {})
    }
  }

  /** 在新文档创建前注入脚本，用于下一次导航。 */
  async addInitScript(source: string) {
    await this.send('Page.addScriptToEvaluateOnNewDocument', { source })
    return { added: source.length }
  }

  // ---------- 仿真 ----------

  async emulate(settings: {
    viewport?: { width: number; height: number; deviceScaleFactor?: number; mobile?: boolean; touch?: boolean; landscape?: boolean }
    userAgent?: string
    colorScheme?: string
    timezone?: string
    network?: { offline?: boolean; latencyMs?: number; downloadKbps?: number; uploadKbps?: number }
    cpu?: number
    geolocation?: { latitude: number; longitude: number; accuracy?: number }
    prefersContrast?: string
    prefersReducedMotion?: string
    extraHeaders?: Record<string, string>
  }) {
    const applied: string[] = []
    const skipped: string[] = []
    if (settings.viewport) {
      const viewport = settings.viewport
      const landscape = viewport.landscape === true
      const width = landscape ? Math.max(viewport.width, viewport.height) : viewport.width
      const height = landscape ? Math.min(viewport.width, viewport.height) : viewport.height
      // Electron 下 CDP 只接受 deviceScaleFactor，width/height 会被静默忽略；
      // 真正改视口必须动 BrowserWindow（由调用方在 emulate 前完成）。
      await this.send('Emulation.setDeviceMetricsOverride', {
        width, height,
        deviceScaleFactor: viewport.deviceScaleFactor ?? 1,
        mobile: viewport.mobile === true,
        screenOrientation: landscape ? { type: 'landscapePrimary', angle: 90 } : { type: 'portraitPrimary', angle: 0 }
      }).catch(error => skipped.push(`viewport: ${error instanceof Error ? error.message : '不支持'}`))
      if (viewport.touch || viewport.mobile) {
        await this.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
          .catch(() => undefined)
      }
      applied.push(`viewport ${width}x${height}${viewport.mobile ? ' mobile' : ''}`)
    }
    if (settings.userAgent) {
      await this.send('Emulation.setUserAgentOverride', { userAgent: settings.userAgent })
      applied.push('userAgent')
    }
    const features: { name: string; value: string }[] = []
    if (settings.colorScheme) features.push({ name: 'prefers-color-scheme', value: settings.colorScheme })
    if (settings.prefersContrast) features.push({ name: 'prefers-contrast', value: settings.prefersContrast })
    if (settings.prefersReducedMotion) features.push({ name: 'prefers-reduced-motion', value: settings.prefersReducedMotion })
    if (features.length) {
      await this.send('Emulation.setEmulatedMedia', { features })
      applied.push(...features.map(item => `${item.name}=${item.value}`))
    }
    if (settings.timezone) {
      await this.send('Emulation.setTimezoneOverride', { timezoneId: settings.timezone })
      applied.push(`timezone ${settings.timezone}`)
    }
    if (settings.geolocation) {
      await this.send('Emulation.setGeolocationOverride', {
        latitude: settings.geolocation.latitude,
        longitude: settings.geolocation.longitude,
        accuracy: settings.geolocation.accuracy ?? 100
      })
      applied.push('geolocation')
    }
    if (settings.network) {
      await this.send('Network.emulateNetworkConditions', {
        offline: settings.network.offline === true,
        latency: Math.max(0, settings.network.latencyMs ?? 0),
        downloadThroughput: Math.round((settings.network.downloadKbps ?? 0) * 1024 / 8),
        uploadThroughput: Math.round((settings.network.uploadKbps ?? 0) * 1024 / 8)
      })
      applied.push('network')
    }
    if (settings.cpu) {
      await this.send('Emulation.setCPUThrottlingRate', { rate: settings.cpu })
      applied.push(`cpu ${settings.cpu}x`)
    }
    if (settings.extraHeaders) {
      await this.setExtraHeaders(settings.extraHeaders)
      applied.push('extraHeaders')
    }
    return { applied, ...(skipped.length ? { skipped } : {}) }
  }

  async resetEmulation() {
    // 每个域的「重置」参数不同，传错会被 CDP 报 Invalid parameters
    await this.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined)
    await this.send('Emulation.setTimezoneOverride', { timezoneId: '' }).catch(() => undefined)
    await this.send('Emulation.clearGeolocationOverride').catch(() => undefined)
    await this.send('Emulation.setUserAgentOverride', { userAgent: '' }).catch(() => undefined)
    await this.send('Emulation.setEmulatedMedia', { features: [] }).catch(() => undefined)
    await this.send('Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => undefined)
    await this.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => undefined)
    await this.send('Network.emulateNetworkConditions', {
      offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1
    }).catch(() => undefined)
    await this.setExtraHeaders(null).catch(() => undefined)
    return { reset: true }
  }

  // ---------- 输入 ----------

  async sendInput(method: 'mouseMoved' | 'mousePressed' | 'mouseReleased', params: Record<string, unknown>) {
    await this.send('Input.dispatchMouseEvent', { type: method, ...params })
  }

  async drag(fromX: number, fromY: number, toX: number, toY: number) {
    const button = { button: 'left', buttons: 1, clickCount: 1 }
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: fromX, y: fromY })
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: fromX, y: fromY, ...button })
    const steps = 12
    for (let step = 1; step <= steps; step++) {
      await this.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved', x: Math.round(fromX + (toX - fromX) * step / steps),
        y: Math.round(fromY + (toY - fromY) * step / steps), buttons: 1
      })
    }
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: toX, y: toY, ...button })
    return { dragged: true }
  }

  async press(keys: string) {
    const combo = keys.trim()
    if (!combo) return { pressed: '' }
    const parts = combo.split('+').map(part => part.trim())
    const key = parts.at(-1) ?? ''
    const modifiers = parts.slice(0, -1).reduce((mask, part) => {
      const lower = part.toLowerCase()
      if (lower === 'alt') return mask | 1
      if (lower === 'control' || lower === 'ctrl') return mask | 2
      if (lower === 'meta' || lower === 'cmd' || lower === 'command') return mask | 4
      if (lower === 'shift') return mask | 8
      return mask
    }, 0)
    const descriptor = describeKey(key)
    const withModifier = modifiers !== 0 && modifiers !== 8
    await this.send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      modifiers, key: descriptor.key, code: descriptor.code,
      windowsVirtualKeyCode: descriptor.vk, nativeVirtualKeyCode: descriptor.vk
    })
    // 纯文本键（字符、Enter、空格）用 char 事件带上文本；组合键不带
    if (descriptor.text && !withModifier) {
      await this.send('Input.dispatchKeyEvent', {
        type: 'char', modifiers, key: descriptor.key, code: descriptor.code,
        windowsVirtualKeyCode: descriptor.vk, nativeVirtualKeyCode: descriptor.vk,
        text: descriptor.text, unmodifiedText: descriptor.text
      })
    }
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp', modifiers, key: descriptor.key, code: descriptor.code,
      windowsVirtualKeyCode: descriptor.vk, nativeVirtualKeyCode: descriptor.vk
    })
    return { pressed: combo }
  }

  async typeText(text: string) {
    const clipped = text.slice(0, 8000)
    await this.send('Input.insertText', { text: clipped })
    return { typed: clipped.length }
  }

  // ---------- 节点定位 ----------

  /**
   * Resolve the temporary attribute written by the page-world `tag` action.
   *
   * `DOM.resolveNode` 返回的是 `{ object: RemoteObject }`，`objectId` 在
   * `object.objectId` 上而不是顶层。以前直接解构顶层会拿到 undefined，
   * `Runtime.callFunctionOn` 随后报「Either objectId or executionContextId
   * or uniqueContextId must be specified」——所有依赖 CDP 真实鼠标事件的
   * 操作（realClick、hover、drag、press、截图取框）都会因此失败。
   */
  async nodeForMarker(marker: string) {
    const root = await this.send('DOM.getDocument', { depth: 0, pierce: false })
    const found = await this.send('DOM.querySelector', { nodeId: root.root.nodeId, selector: `[data-cz-node="${marker}"]` })
    if (!found?.nodeId) throw new Error('元素已从页面移除，请重新 snapshot')
    const described = await this.send('DOM.describeNode', { nodeId: found.nodeId })
    return { nodeId: found.nodeId as number, backendNodeId: described?.node?.backendNodeId as number }
  }

  async uploadToMarker(marker: string, files: string[]) {
    const { backendNodeId } = await this.nodeForMarker(marker)
    if (!backendNodeId) throw new Error('无法定位文件输入框')
    await this.send('DOM.setFileInputFiles', { files, backendNodeId })
    return { uploaded: files.length }
  }

  async evaluateOnMarker(marker: string, expression: string) {
    const { backendNodeId } = await this.nodeForMarker(marker)
    const resolved = await this.send('DOM.resolveNode', { backendNodeId })
    // 协议规定在 object 里；保留顶层兜底，避免不同 Chromium 版本差异再次打断点击
    const objectId = resolved?.object?.objectId ?? resolved?.objectId
    if (!objectId) throw new Error('无法定位该元素，请重新 snapshot')
    const response = await this.send('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: `function (value) { ${expression} }`,
      returnByValue: true,
      awaitPromise: true
    })
    if (response?.exceptionDetails) {
      throw new Error(clip(response.exceptionDetails.exception?.description ?? '脚本异常', 1200))
    }
    return response?.result?.value
  }

  // ---------- 截图与录屏 ----------

  /** Capture beyond the viewport, which capturePage() cannot do. */
  async capture(options: {
    fullPage?: boolean; clip?: { x: number; y: number; width: number; height: number }
    format?: 'png' | 'jpeg' | 'webp'; quality?: number; signal?: AbortSignal
  }) {
    const format = options.format ?? 'png'
    const params: Record<string, unknown> = {
      format, captureBeyondViewport: options.fullPage === true, fromSurface: true
    }
    if (format !== 'png' && options.quality !== undefined) {
      params.quality = Math.min(100, Math.max(0, options.quality))
    }
    if (options.clip) params.clip = { ...options.clip, scale: 1 }
    try {
      // 页面未渲染（后台标签、窗口被遮挡）时 fromSurface 截图会永不回包，
      // 所以这里必须限时，超时就退回 Electron 自己的 capturePage
      const shot = await this.send('Page.captureScreenshot', params, options.fullPage ? 8000 : 3000, options.signal)
      const data = typeof shot?.data === 'string' ? shot.data : ''
      if (!data) throw new Error('截图失败：浏览器未返回图像')
      return { buffer: Buffer.from(data, 'base64'), format, fullPage: !!options.fullPage }
    } catch (error) {
      options.signal?.throwIfAborted()
      if (options.clip || this.disposed || this.wc.isDestroyed()) throw error
      // 备用路径也依赖合成帧，后台页面可能一直不返回。元素截图不能回退到整个视口。
      const image = await withTimeout(() => this.wc.capturePage(), 2000,
        '截图超时，页面未返回图像。请改用 snapshot 或 get 读取页面内容。', options.signal)
      if (image.isEmpty()) throw new Error('截图失败：页面未渲染，请确认标签在前台可见')
      return { buffer: image.toPNG(), format: 'png' as const, fullPage: false }
    }
  }

  async startScreencast(options: { format?: 'jpeg' | 'png'; quality?: number; maxWidth?: number; maxHeight?: number; everyNthFrame?: number }) {
    if (this.cast) throw new Error('已经在录屏，先 stopScreencast')
    if (this.wc.isDestroyed()) throw new Error('网页已关闭')
    this.cast = { frames: [], dropped: 0, started: Date.now(), acking: false }
    await this.send('Page.startScreencast', {
      format: options.format ?? 'jpeg',
      quality: options.quality ?? 70,
      maxWidth: options.maxWidth ?? 1280,
      maxHeight: options.maxHeight ?? 720,
      everyNthFrame: options.everyNthFrame ?? 1
    })
    return { recording: true }
  }

  stopScreencast() {
    if (!this.cast) throw new Error('当前没有在录屏')
    const { frames, dropped, started } = this.cast
    this.cast = null
    this.send('Page.stopScreencast').catch(() => undefined)
    return { frames, dropped, durationMs: Date.now() - started }
  }

  get recording() {
    return !!this.cast
  }

  // ---------- 性能追踪 ----------

  async startTrace(options: { categories?: string[]; screenshots?: boolean }) {
    if (this.trace) throw new Error('已经在追踪，先 stopTrace')
    this.trace = { events: [], started: Date.now(), done: false }
    await this.send('Performance.enable').catch(() => undefined)
    await this.send('Tracing.start', {
      transferMode: 'ReportEvents',
      traceConfig: {
        includedCategories: options.categories?.length ? options.categories : [
          'devtools.timeline', 'disabled-by-default-devtools.timeline',
          'disabled-by-default-devtools.timeline.frame', 'blink.user_timing',
          'loading', 'v8', 'v8.execute', 'disabled-by-default-v8.gc',
          'blink.console', 'renderer.scheduler', 'latencyInfo',
          ...(options.screenshots ? ['disabled-by-default-devtools.screenshot'] : [])
        ],
        excludedCategories: ['*']
      }
    })
    return { tracing: true, started: this.trace.started }
  }

  async stopTrace() {
    const trace = this.trace
    if (!trace) throw new Error('当前没有在追踪')
    await this.send('Tracing.end')
    const until = Date.now() + 30_000
    while (!trace.done && Date.now() < until) await delay(100)
    this.trace = null
    if (!trace.done) throw new Error('追踪数据未能在 30 秒内收完')
    const metrics = await this.send('Performance.getMetrics').catch(() => null)
    return {
      events: trace.events as Record<string, any>[],
      started: trace.started,
      durationMs: Date.now() - trace.started,
      metrics: (metrics?.metrics ?? []).reduce((acc: Record<string, number>, item: any) => {
        acc[item.name] = item.value
        return acc
      }, {})
    }
  }

  get tracing() {
    return !!this.trace
  }

  // ---------- 堆快照 ----------

  async takeHeapSnapshot() {
    if (this.heap) throw new Error('已经有一个堆快照在进行')
    this.heap = { chunks: [], started: Date.now() }
    try {
      await this.send('HeapProfiler.enable')
      await this.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false, captureNumericValue: true })
      const text = this.heap.chunks.join('')
      if (!text) throw new Error('堆快照为空')
      return { text, ms: Date.now() - this.heap.started }
    } finally {
      this.heap = null
      await this.send('HeapProfiler.disable').catch(() => undefined)
    }
  }

  // ---------- 日志断点 ----------

  async setLogpoints(specs: LogpointSpec[]) {
    // 脚本必须在 Debugger 已开启后才会推送 scriptParsed；若此前从未启用，
    // 这里开启后需要等一轮事件到达才能定位。
    const wasEnabled = this.debuggerEnabled
    await this.send('Debugger.enable').catch(() => undefined)
    this.debuggerEnabled = true
    if (!wasEnabled) await delay(400)
    const results: LogpointResult[] = []
    for (const spec of specs) {
      const line = Math.max(0, spec.line - 1)
      const column = spec.column !== undefined ? Math.max(0, spec.column - 1) : undefined
      // 条件里打印再返回 false，命中时不暂停，只留一条控制台消息
      const condition = `(() => { try { console.log(${JSON.stringify(`[logpoint] ${spec.url}:${spec.line}`)}, ${spec.expression}) } catch (error) { console.log('[logpoint error]', error && error.message) } return false })()`
      const targets = this.scripts.filter(script =>
        script.url === spec.url || script.url.endsWith(spec.url) || script.url.includes(spec.url))
      if (!targets.length) {
        const known = [...new Set(this.scripts.map(script => script.url))].slice(0, 15)
        results.push({
          ...spec, bound: 0, locations: [],
          notice: `还没有解析到匹配的脚本（已加载 ${this.scripts.length} 个）。用 reload 重新加载页面后再设置；当前可见脚本：${known.join('、') || '无'}`
        })
        continue
      }
      let bound = 0
      const locations: string[] = []
      let notice: string | undefined
      for (const script of targets.slice(0, 20)) {
        try {
          const reply = await this.send('Debugger.setBreakpointByUrl', {
            lineNumber: line,
            ...(column !== undefined ? { columnNumber: column } : {}),
            url: script.url,
            condition
          })
          const list: any[] = reply?.locations ?? []
          bound += list.length
          for (const location of list) {
            locations.push(`${script.url}:${(location.lineNumber ?? 0) + 1}${location.columnNumber !== undefined ? `:${location.columnNumber + 1}` : ''}`)
          }
          if (!list.length && reply?.breakpointId) {
            // 已设置但该行暂无可执行代码，行号会被 CDP 顺移到下一个可执行位置
            bound += 1
            locations.push(`${script.url}:${spec.line}`)
          }
        } catch (error) {
          notice = clip(error instanceof Error ? error.message : '设置失败', 200)
        }
      }
      results.push({
        ...spec, bound, locations: locations.slice(0, 20),
        notice: notice ?? (targets.some(script => script.sourceMapURL)
          ? '该脚本带 source map，这里按生成后的行号设置，不支持映射回源码位置'
          : undefined)
      })
    }
    return { count: results.length, items: results }
  }

  async clearLogpoints() {
    await this.send('Debugger.disable').catch(() => undefined)
    this.debuggerEnabled = false
    return { cleared: true }
  }

  // ---------- Cookie / 存储 ----------

  async cookies(urls?: string[]) {
    const result = await this.send('Network.getCookies', urls?.length ? { urls } : {})
    const list: any[] = result?.cookies ?? []
    return list as Record<string, unknown>[]
  }

  async setCookie(cookie: Record<string, unknown>) {
    await this.send('Network.setCookie', cookie)
    return { set: true }
  }

  async clearCookies() {
    await this.send('Network.clearBrowserCookies')
    return { cleared: true }
  }

  async storage(origin: string) {
    const result = await this.send('DOMStorage.getDOMStorageItems', {
      storageId: { securityOrigin: origin, isLocalStorage: true }
    })
    const entries: [string, string][] = result?.entries ?? []
    return Object.fromEntries(entries.slice(0, 500).map(([key, value]) => [key, clip(value, 4000)]))
  }

  get url() {
    return this.wc.isDestroyed() ? '' : this.wc.getURL()
  }

  get ready() {
    return this.attached && !this.disposed && !this.wc.isDestroyed()
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.requests = []
    this.byRequestId.clear()
    this.consoles = []
    this.bodies.clear()
    this.scripts = []
    this.heap = null
    this.trace = null
    this.cast = null
    try {
      this.dbg.off('message', this.onMessage)
      if (this.dbg.isAttached()) this.dbg.detach()
    } catch { /* window already gone */ }
    this.attached = false
  }
}

export function openCdp(wc: WebContents) {
  return new CdpSession(wc)
}

const special: Record<string, { key: string; code: string; vk: number; text?: string }> = {
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', vk: 9 },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  Esc: { key: 'Escape', code: 'Escape', vk: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  Delete: { key: 'Delete', code: 'Delete', vk: 46 },
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  Home: { key: 'Home', code: 'Home', vk: 36 },
  End: { key: 'End', code: 'End', vk: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', vk: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', vk: 34 }
}

function describeKey(key: string) {
  if (special[key]) return special[key]
  if (/^F\d{1,2}$/i.test(key)) {
    const index = Number(key.slice(1))
    return { key: `F${index}`, code: `F${index}`, vk: 111 + index }
  }
  if (key.length === 1) {
    const upper = key.toUpperCase()
    const code = /[a-z]/i.test(key) ? `Key${upper}`
      : /[0-9]/.test(key) ? `Digit${key}`
      : key === ' ' ? 'Space' : ''
    const vk = /[a-z]/i.test(key) ? upper.charCodeAt(0)
      : /[0-9]/.test(key) ? key.charCodeAt(0)
      : key === ' ' ? 32 : key.toUpperCase().charCodeAt(0)
    return { key, code, vk, text: key }
  }
  return { key, code: key, vk: 0, text: key.length <= 4 ? undefined : key }
}
