// node --experimental-strip-types --test tests/agent.test.ts
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { Session } from 'node:inspector/promises'
import { test } from 'node:test'
import {
  fauxAssistantMessage as reply, fauxProvider, fauxText, fauxThinking, fauxToolCall as call
} from '@earendil-works/pi-ai/providers/faux'
import { runAgent, runWithProvider } from '../src/main/agent.ts'
import { browserInput, createBrowserAgent } from '../src/main/browser-agent.ts'
import { CdpSession } from '../src/main/browser-cdp.ts'
import type { Browser } from '../src/main/browser.ts'
import type { Policy } from '../src/main/permissions.ts'
import { modelCapabilities } from '../src/main/model-catalog.ts'
import type { ChatEvent } from '../src/shared/types.ts'

function fixture() {
  const events: ChatEvent[] = []
  const controller = new AbortController()
  const faux = fauxProvider({ tokenSize: { min: 1, max: 1 } })
  const options: Parameters<typeof runAgent>[0] = {
    config: { provider: 'openai', model: 'qwen3:8b', hasKey: false, endpoint: 'http://localhost:11434/v1' },
    request: {
      id: 'r', sessionId: 's', thinking: 'medium', contextWindow: 32000, maxOutput: 8192,
      history: [{ role: 'assistant', content: '上轮回答' }], prompt: '本轮问题',
      service: '', skills: [], workspace: null
    },
    content: '当前网页和问题', system: '只按用户指令操作', signal: controller.signal,
    send: event => events.push(event),
    host: { guard() {}, call: async () => '脚本输出' }
  }
  const snapshot = () => events.filter(event => event.type !== 'status').map(event => {
    if (event.type === 'plan') return event.todos.map(item => item.status).join(',')
    if (event.type === 'timeline') return `${event.step.title}:${event.step.status}`
    if (event.type === 'text') return event.value
    return event.type
  })
  return { events, options, controller, faux, snapshot, run: () => runWithProvider(options, faux.provider) }
}

test('M3-80: pi 循环、计划推进、正文流和用量', async () => {
  const { options, events, faux, snapshot, run } = fixture()
  const trace: unknown[] = []
  options.host = {
    guard() {},
    call: async (name, args, signal, parent) => {
      trace.push([name, args, signal.aborted, parent])
      return '脚本输出'
    }
  }
  faux.setResponses([
    (ctx, stream) => {
      trace.push(ctx.messages.map(m => m.role), stream?.identity?.attribution, stream?.sessionId)
      return reply(call('plan', { todos: [{ text: '摘取标题', status: 'in_progress' }] }))
    },
    reply(call('read', { file_path: 'a.txt' })),
    ctx => {
      trace.push(JSON.stringify(ctx.messages.at(-1)).includes('脚本输出'))
      return reply([fauxThinking('私有内容'), fauxText('<think>隐藏</think>完毕'), fauxText('。')])
    }
  ])
  await run()
  assert.deepEqual(trace, [['system', 'assistant', 'user'], null, 's', ['read', { file_path: 'a.txt' }, false, undefined], true])
  assert.deepEqual(snapshot(), ['usage', 'in_progress', 'usage', 'completed', '完毕', '。', 'usage'])
  const phases = events.flatMap(event => event.type === 'status' ? [event.value] : [])
  assert.deepEqual(phases, ['waiting', 'preparing', 'executing', 'waiting', 'preparing', 'executing', 'waiting', 'thinking', 'answering'])
  assert.doesNotMatch(JSON.stringify(events), /私有内容|隐藏/)
  assert.ok(events.every(event => event.type !== 'usage' || event.tokens > 0))
})

test('M3-80: 权限拦截回传工具错误，不能虚报完成', async () => {
  const { options, faux, snapshot, run } = fixture()
  options.host = {
    guard() {},
    call: async () => {
      throw Object.assign(new Error('文件访问被 Write 规则拒绝'), { name: 'CommandError' })
    }
  }
  const errors: boolean[] = []
  faux.setResponses([
    reply([call('plan', { todos: [{ text: '写入', status: 'completed' }] }), call('write', { file_path: 'a.txt', content: 'a' })]),
    ctx => {
      for (const m of ctx.messages) if (m.role === 'toolResult') errors.push(m.isError)
      return reply('拒绝')
    }
  ])
  await run()
  assert.deepEqual(errors, [true, true])
  assert.deepEqual(snapshot(), ['usage', '拒绝', 'usage'])
})

test('M3-80: 父任务中断传播到子任务和工具，等待清理后才返回', async () => {
  const { options, controller, faux, snapshot, run } = fixture()
  let settled = false
  const calls: string[] = []
  options.host = {
    guard() {},
    call: async (_name, args, signal) => {
      calls.push(String((args as { file_path?: string }).file_path))
      controller.abort()
      await new Promise(resolve => setImmediate(resolve))
      settled = signal.aborted
      throw new Error('private')
    }
  }
  faux.setResponses([
    reply(call('task', { description: '摘录', prompt: '摘录内容' })),
    reply([call('read', { file_path: 'first' }), call('read', { file_path: 'second' })])
  ])
  await assert.rejects(run, { name: 'AbortError' })
  assert.equal(settled, true)
  assert.deepEqual(calls, ['first'])
  assert.equal(faux.state.callCount, 2)
  assert.deepEqual(snapshot(), ['usage', '摘录:running', '摘录:cancelled'])
})

test('子任务并行、独立上下文，父任务只得到最终摘要', { timeout: 3000 }, async () => {
  const { options, events, faux, run } = fixture()
  const parents: (string | undefined)[] = []
  let release!: () => void
  const barrier = new Promise<void>(resolve => { release = resolve })
  options.host = {
    guard() {},
    call: async (_name, _args, _signal, parent) => {
      parents.push(parent)
      if (parents.length === 2) release()
      await barrier
      return '仅子任务可见'
    }
  }
  const transcripts: string[] = []
  faux.setResponses([
    reply(['A', 'B'].map(description => call('task', { description, prompt: description }))),
    ...['A', 'B'].map(code => (ctx: unknown) => {
      transcripts.push(JSON.stringify(ctx))
      return reply([fauxText('中间内容'), call('read', { file_path: code })])
    }),
    reply('摘要1'), reply('摘要2'),
    ctx => { transcripts.push(JSON.stringify(ctx)); return reply('汇总') }
  ])
  await run()
  const steps = events.flatMap(e => e.type === 'timeline' ? [e.step] : [])
  assert.deepEqual(steps.map(s => s.status), ['running', 'running', 'done', 'done'])
  assert.equal(new Set(parents).size, 2)
  assert.deepEqual(new Set(parents), new Set(steps.map(s => s.id)))
  for (const transcript of transcripts.slice(0, 2)) {
    assert.doesNotMatch(transcript, /上轮回答|当前网页和问题|"name":"(?:task|plan)"/)
    assert.match(transcript, /"name":"read"/)
    assert.doesNotMatch(transcript, /"name":"(?:write|edit|rm|bash|background|ffmpeg|codemode)"/)
  }
  assert.match(transcripts[2], /摘要1/)
  assert.match(transcripts[2], /摘要2/)
  assert.doesNotMatch(transcripts[2], /中间内容|仅子任务可见/)
  assert.doesNotMatch(JSON.stringify(events), /中间内容|仅子任务可见/)
})

test('两种协议的请求路径、重定向保护和错误脱敏（模拟 fetch）', async t => {
  const { options, events } = fixture()
  const captured: Request[] = []
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    captured.push(new Request(input, init))
    return Response.json({ error: { message: 'private-response-body' } }, { status: 401 })
  })
  assert.deepEqual(modelCapabilities(options.config).levels, ['off', 'minimal', 'low', 'medium', 'high'])
  await assert.rejects(runAgent(options), error => !String(error).includes('private-response-body'))
  options.config = { provider: 'anthropic', endpoint: 'https://example.invalid/v1', model: 'claude-sonnet-4-6', hasKey: true }
  options.key = 'private-test-key'
  await assert.rejects(runAgent(options), error => !/private/.test(String(error)))
  assert.deepEqual(captured.map(r => r.redirect), ['error', 'error'])
  assert.deepEqual(captured.map(r => new URL(r.url).pathname), ['/v1/chat/completions', '/v1/messages'])
  assert.equal(captured[0].headers.get('authorization'), 'Bearer local')
  assert.equal(captured[1].headers.get('x-api-key'), options.key)
  const [openai, anthropic] = await Promise.all(captured.map(r => r.json()))
  assert.equal(openai.enable_thinking, undefined)
  assert.equal(openai.reasoning_effort, 'medium')
  assert.equal(openai.max_tokens, options.request.maxOutput)
  assert.deepEqual(openai.tools.map((tool: { function: { name: string } }) => tool.function.name),
    ['read', 'find', 'grep', 'write', 'edit', 'rm', 'bash', 'background', 'ffmpeg', 'plan', 'task'])
  assert.equal(anthropic.thinking.display, 'omitted')
  options.config = { provider: 'gateway', endpoint: '', model: 'anthropic/claude-sonnet-4.6', hasKey: true }
  options.request.prompt = '搜索'
  options.browser = { async run() { return '' }, async close() {} }
  options.schedule = () => []
  await assert.rejects(runAgent(options), /HTTP 401.*ai-gateway\.vercel\.sh/)
  const gateway = captured[2]
  const { origin, pathname } = new URL(gateway.url)
  assert.equal(origin + pathname, 'https://ai-gateway.vercel.sh/v1/messages')
  assert.equal(gateway.redirect, 'error')
  assert.equal(gateway.headers.get('x-api-key'), options.key)
  const body = await gateway.json()
  assert.equal(body.model, options.config.model)
  assert.deepEqual(body.tools.map((tool: { name: string }) => tool.name), ['browser', 'propose', 'schedule'])
  assert.doesNotMatch(JSON.stringify(events), /private/)
})

test('eval 兼容仅传 value 的脚本，保留显式传参和其他命令的语义', () => {
  const target = '(() => document.title)()'
  for (const action of ['eval', 'evaluate', 'evaluateScript', 'script']) {
    assert.deepEqual(browserInput.parse({ action, value: target }), { action: 'eval', target })
    assert.deepEqual(browserInput.parse({ action, target: '  ', value: target }), { action: 'eval', target })
  }
  const args = { action: 'eval', target: 'return arguments[0]', value: '["hello"]' }
  assert.deepEqual(browserInput.parse(args), args)
  const fill = { action: 'fill', target: 'e1', value: 'hello' }
  assert.deepEqual(browserInput.parse(fill), fill)
  const long = ' '.repeat(4096) + target
  assert.equal(browserInput.parse({ action: 'eval', target: long }).target, long)
  assert.equal(browserInput.safeParse({ action: 'goto', target: long }).success, false)
})

test('eval 等待 Promise 并保留对象结果，失败时不重跑脚本', async t => {
  // 用 V8 自带的调试通道验证 CDP 行为，只运行下方固定的测试表达式。
  const inspector = new Session()
  inspector.connect()
  t.after(() => inspector.disconnect())
  const commands: string[] = []
  const channel = new CdpSession({
    isDestroyed: () => false,
    debugger: {
      isAttached: () => true,
      sendCommand(method: string, params: object) {
        commands.push(method)
        return inspector.post(method, params)
      }
    }
  } as unknown as Electron.WebContents)
  const evaluate = (script: string, args?: string[]) =>
    channel.evaluate(script, { awaitPromise: true, returnByValue: true, timeoutMs: 3000, args })
  assert.deepEqual((await evaluate('(async () => ({ n: 42 }))()')).value, { n: 42 })
  assert.deepEqual((await evaluate('({ a: [1, null] })')).value, { a: [1, null] })
  assert.equal((await evaluate('await Promise.resolve(23)')).value, 23)
  assert.equal((await evaluate('return await Promise.resolve(arguments[0]) // end', ['ok'])).value, 'ok')
  await assert.rejects(evaluate('Promise.reject(new Error("failed once"))'), /failed once/)
  await assert.rejects(evaluate('const n = 1;\nreturn n + ;', ['arg']), /第 2 行.*SyntaxError/)
  assert.equal(commands.filter(method => method === 'Runtime.evaluate').length, 6)
  assert.equal(commands.filter(method => method === 'Runtime.releaseObjectGroup').length, 6)
})

test('选择器截图默认只发送预览，明确保存时才返回文件路径', async t => {
  const { options, events } = fixture()
  const png = readFileSync('icon.png')
  const data = png.toString('base64')
  assert.ok(data.length > 20000)
  const args = { action: 'screenshot', selector: 'main :is(#chart, .plot)' }
  let callArgs: typeof args & { save?: boolean } = args
  const box = { x: 0, y: 0, width: 120, height: 80 }
  const wc = { executeJavaScriptInIsolatedWorld: async () => ({ data: box }) }
  t.mock.method(CdpSession.prototype, 'attach', async () => {})
  t.mock.method(CdpSession.prototype, 'capture', async ({ clip }: { clip: unknown }) => {
    assert.deepEqual(clip, box)
    return { buffer: png, format: 'png', fullPage: true }
  })
  const save = t.mock.fn(async () => '/test/chart.png')
  const browser = {
    agentTarget: () => ({ wc, doc: 'doc', url: 'https://example.test', ready: true }),
    lockAgentTab() {}, agentStep() {}, finishAgentRun() {}, saveAgentScreenshot: save
  } as unknown as Browser
  options.browser = createBrowserAgent(browser, { id: 'tab' }, {} as Policy, options.request.id,
    options.signal, options.send, process.cwd())
  t.after(() => options.browser!.close())
  const requests: { messages: { role: string; content: unknown }[] }[] = []
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = await new Request(input, init).json()
    requests.push(body)
    const first = requests.length % 2 === 1
    const delta = first ? { tool_calls: [{ id: 'shot', index: 0, type: 'function',
      function: { name: 'browser', arguments: JSON.stringify(callArgs) } }] } : { content: '完成' }
    const chunk = { choices: [{ delta, finish_reason: first ? 'tool_calls' : 'stop' }] }
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
  })
  for (const vision of [true, false]) {
    options.config.vision = vision
    await runAgent(options)
  }
  assert.equal(save.mock.callCount(), 0)
  assert.ok(events.every(e => e.type !== 'timeline' || !e.step.output))
  callArgs = { ...args, save: true }
  options.request.prompt = options.content = '请保存图表截图'
  await runAgent(options)
  assert.equal(save.mock.callCount(), 1)
  assert.ok(events.some(e => e.type === 'timeline' && e.step.output?.path === '/test/chart.png'))
  const messages = requests[1].messages
  const text = String(messages.find(m => m.role === 'tool')?.content)
  assert.match(text, /"saved":false/)
  assert.doesNotMatch(text, /"path"|已保存/)
  assert.ok(!text.includes(data.slice(0, 64)))
  const images = messages.flatMap(m => Array.isArray(m.content) ? m.content.filter(b => b.type === 'image_url') : [])
  assert.equal(images.length, 1)
  assert.ok(images[0].image_url.url === 'data:image/png;base64,' + data)
  assert.match(JSON.stringify(requests[3].messages), /未保存到本地，当前模型不支持图片输入/)
  assert.match(JSON.stringify(requests[5].messages), /chart\.png/)
  assert.ok(!JSON.stringify([events, requests[3]]).includes(data.slice(0, 64)))
})

test('模型拒绝工具声明时仅重试一次普通问答', async t => {
  const { options, snapshot } = fixture()
  const toolCounts: number[] = []
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const { tools } = await new Request(input, init).json()
    toolCounts.push(tools?.length ?? 0)
    if (tools) return Response.json({ error: { message: 'model does not support tools' } }, { status: 400 })
    const chunk = { choices: [{ delta: { content: '答案', reasoning_content: '隐藏' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 } }
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
  })
  await runAgent(options)
  assert.deepEqual(toolCounts, [11, 0])
  assert.deepEqual(snapshot(), ['答案', 'usage'])
})

test('无效工具调用也计入轮数，不会无限重试', async () => {
  const { faux, run } = fixture()
  faux.setResponses(Array.from({ length: 31 }, () => reply(call('unknown', {}))))
  await assert.rejects(run, /执行上限/)
  assert.equal(faux.state.callCount, 30)
})

test('每轮只允许四个子任务，并行批次部分失败不能推进计划', async () => {
  const { events, faux, run } = fixture()
  const results: boolean[] = []
  faux.setResponses([
    reply(call('plan', { todos: [{ text: '抽取', status: 'in_progress' }] })),
    reply(['A', 'B', 'C', 'D', 'E'].map(description => call('task', { description, prompt: description }))),
    ...['A', 'B', 'C', 'D'].map(text => reply(text)),
    ctx => {
      for (const m of ctx.messages) if (m.role === 'toolResult' && m.toolName === 'task') results.push(m.isError)
      return reply('部分完成')
    }
  ])
  await run()
  assert.deepEqual(results, [false, false, false, false, true])
  assert.equal(events.filter(e => e.type === 'timeline' && e.step.status === 'done').length, 4)
  assert.equal(events.filter(e => e.type === 'plan').length, 1)
})

test('默认允许把工作目录内的编辑交给文件工具', async () => {
  const { options, faux, run } = fixture()
  options.request.workspace = '/workspace'
  const edit = { file_path: 'a.txt', oldText: 'a', newText: 'b' }
  const calls: unknown[] = []
  options.host = { guard() {}, call: async (name, args) => { calls.push([name, args]); return '成功' } }
  faux.setResponses([reply(call('edit', edit)), reply('已编辑')])
  await run()
  assert.deepEqual(calls, [['edit', edit]])
})

test('按分工并行推进计划，不误标其他待办', async () => {
  const { events, faux, run } = fixture()
  faux.setResponses([
    reply(call('plan', { todos: [
      { text: '甲', status: 'in_progress' }, { text: '乙', status: 'pending' }, { text: '丙', status: 'pending' }
    ] })),
    reply(['甲', '乙'].map(description => call('task', { description, prompt: description, tools: [] }))),
    reply('甲结果'), reply('乙结果'), reply('汇总')
  ])
  await run()
  const plans = events.flatMap(event => event.type === 'plan' ? [event.todos.map(item => item.status)] : [])
  assert.deepEqual(plans, [['in_progress', 'pending', 'pending'], ['completed', 'completed', 'pending']])
})

test('子 Agent 只获得指定工具，浏览器收到只读子任务标识', async () => {
  const { options, events, faux, run } = fixture()
  let parentId: string | undefined
  options.browser = {
    async run(_args, _signal, parent) { parentId = parent; return '标题' },
    async close() {}
  }
  let tools: string[] = []
  faux.setResponses([
    reply(call('task', { description: '读取标题', prompt: '获取标题', tools: ['browser'] })),
    ctx => {
      tools = ctx.messages.flatMap(m => m.role === 'system' ? m.toolsAdded?.map(tool => tool.name) ?? [] : [])
      return reply(call('browser', { action: 'get', target: 'title' }))
    },
    reply('标题'), reply('汇总')
  ])
  await run()
  assert.deepEqual(tools, ['browser'])
  assert.ok(parentId)
  assert.ok(events.some(e => e.type === 'timeline' && e.step.task && e.step.id === parentId))
})

test('最大输出默认 16K，大上下文额度按剩余空间收紧', async t => {
  const { sessionOptions } = await import('../src/shared/context-window.ts')
  const { modelCapabilities } = await import('../src/main/model-catalog.ts')
  const kimiCaps = modelCapabilities({ provider: 'openai', model: 'kimi-k3', hasKey: false, endpoint: 'https://api.moonshot.cn/v1' })
  assert.equal(kimiCaps.maxOutput, 1_048_576)
  assert.equal(sessionOptions(kimiCaps).maxOutput, 16_384)
  assert.equal(sessionOptions(kimiCaps, { maxOutput: 384_000 }).maxOutput, 384_000)

  const { options } = fixture()
  options.config = { provider: 'openai', model: 'kimi-k3', hasKey: false, endpoint: 'http://localhost:11434/v1' }
  options.request.maxOutput = 16_384
  options.content = '汉'.repeat(30_000)
  const captured: Request[] = []
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    captured.push(new Request(input, init))
    return Response.json({ error: { message: 'stop after capture' } }, { status: 400 })
  })
  await assert.rejects(runAgent(options))
  const body = await captured[0].json()
  assert.ok(body.max_tokens > 0 && body.max_tokens < options.request.maxOutput)
})

// 真实场景里请求的 max_tokens 与模型 maxTokens 相等、且实际输出正好顶满（output == maxTokens），
// pi 不会自作主张压缩重试，截断交由客户端续写。faux 按 4 字符 ≈ 1 token 估算 usage.output。
const full = '甲'.repeat(32_768)

function limitedFaux() {
  return fauxProvider({ tokenSize: { min: 1, max: 1 }, models: [{ id: 'faux-1', maxTokens: 8192 }] })
}

test('输出达到上限被截断时自动续写并拼接完整回答', async () => {
  const { options, events } = fixture()
  const faux = limitedFaux()
  const seen: string[] = []
  faux.setResponses([
    ctx => {
      seen.push(JSON.stringify(ctx.messages.at(-1)))
      return reply(fauxText(full), { stopReason: 'length' })
    },
    ctx => {
      seen.push(JSON.stringify(ctx.messages.at(-1)))
      return reply(fauxText('后半段'))
    }
  ])
  await runWithProvider(options, faux.provider)
  const text = events.filter(event => event.type === 'text').map(event => event.value).join('')
  assert.equal(text, full + '后半段')
  assert.ok(events.some(event => event.type === 'step' && /自动续写/.test(event.value)))
  assert.match(seen[1], /继续输出剩余内容/)
  assert.equal(faux.state.callCount, 2)
})

test('连续达到输出上限时在限定次数内报上限错误', async () => {
  const { options } = fixture()
  const faux = limitedFaux()
  faux.setResponses([
    reply(fauxText(full), { stopReason: 'length' }),
    reply(fauxText(full), { stopReason: 'length' }),
    reply(fauxText(full), { stopReason: 'length' }),
    reply(fauxText(full), { stopReason: 'length' })
  ])
  await assert.rejects(runWithProvider(options, faux.provider), /回答达到本次输出上限（8192 token）/)
  assert.equal(faux.state.callCount, 4)
})
