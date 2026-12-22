# 橙子浏览器的 Agent 运行时

聊天、定时任务和只读子任务统一通过 `@earendil-works/pi-coding-agent@1.10.0` 的 `createAgentSession` 运行。Pi 负责模型调用、工具循环、插话、停止和自动压缩。每次任务使用独立的内存会话，主任务从浏览器导入对话历史，子任务只接收分配的内容。

`src/main/agent.ts` 按任务注册浏览器允许的工具，将 Pi 事件转换成聊天进度。模型使用浏览器配置的服务和密钥，技能由浏览器提供。会话不自动加载工作目录中的 Pi 扩展。上下文压缩使用同一模型服务，可能产生额外请求。

## 历史选型记录

以下为早期方案和验证记录，依赖与执行流程以当前实现为准。

> 状态：已选型并实测（`@earendil-works/pi-agent-core@1.10.0` + `pi-ai@1.10.0` + `pi-codemode@1.10.0`，均 MIT）
> 结论：**采纳 pi-agent-core + pi-ai + pi-codemode 三个包，不采纳 pi-durable / pi-tui / chord。**
> 配套文档：`docs/codemode-spec.md`（工具层）、`docs/manual-test-cases.md`（验收）

---

## 0. 包名与版本已变（重要）

| 旧（本文档早期版本写的） | 现在 |
|---|---|
| `@mariozechner/pi-agent-core@0.73.1` | **`@earendil-works/pi-agent-core@1.10.0`** |
| `@mariozechner/pi-ai@0.73.1` | **`@earendil-works/pi-ai@1.10.0`** |
| — | **`@earendil-works/pi-codemode@1.10.0`**（新增，见 §4） |

仓库：<https://github.com/earendil-works/pi>（monorepo，MIT）。**已过 1.0**，但 1.x 是相对 0.x 的破坏性重构 —— 见 §2。

---

## 1. 采纳哪几个包

| 包 | 采纳 | 理由 |
|---|---|---|
| `pi-agent-core` | ✅ | Agent Loop、事件流、工具循环、中断、钩子。我们的 `Agent` 实例 |
| `pi-ai` | ✅ | 双协议 + compat 补丁层 + `fauxProvider` 测试底座 |
| **`pi-codemode`** | ✅ | **QuickJS-WASM 沙箱，替掉我们原计划自写的 `node:vm` 沙箱。这是本轮最重要的发现 —— 见 §4** |
| `pi-durable` | ❌ | 标着 **Experimental**（"API changes without notice"）；自带整套 conversation/storage/hook 抽象，与「纯本地 + JSON 文件」定位冲突。它的 code mode **断点续跑**思路值得借鉴，M5 后再评估 |
| `pi-tui` | ❌ | 终端 UI 库，我们是 Electron GUI |
| `chord` | ❌ | 仅被 `pi-durable` 依赖 |
| `pi-telemetry` | ⚠️ | 是 `pi-ai` 的传递依赖，无法避免；但不主动配置任何上报 |

---

## 2. 1.x 的破坏性变更（实测，必须知道）

### 2.1 模型获取 API 全换了

```ts
// 0.x（文档早期版本）
import { getModel, getProviders, getModels } from '@mariozechner/pi-ai'
getModel('deepseek', 'deepseek-chat')

// 1.x —— 上面三个全都不存在了
import { createProvider, createModels } from '@earendil-works/pi-ai'
```

1.x 的导出是 87 个，含 `createProvider` / `createModels` / `fauxProvider` / `lazyApi` / `lazyStream`，**没有** `getModel` / `getModels` / `getProviders`。

> 这反而更符合我们的需求：本来就不该依赖内置模型表（§2.3），现在必须自己建 provider。

### 2.2 `Agent` 必须显式传 `streamFn`

```ts
new Agent({ ... })   // ❌ Error: No default stream function configured.
```

`streamFn` 在 1.x 的 `AgentOptions` 里是**必填**（TS 层面 `streamFn: StreamFn` 无问号）。实测不传直接抛：

```
Error: No default stream function configured. Pass streamFn explicitly or call setDefaultStreamFn().
```

修法二选一：

```ts
import { setDefaultStreamFn } from '@earendil-works/pi-agent-core'
setDefaultStreamFn(myStreamFn)          // 全局一次

// 或每个 Agent 传
new Agent({ streamFn: provider.streamSimple, ... })
```

**注意**：`provider.streamSimple` 在 `provider` 对象上，**不在** `faux.api` 上（`faux.api` 是个数组）。实测踩过。

### 2.3 工具参数 schema 换成 `pi-schema`

```ts
// 0.x
import { Type } from 'typebox'
parameters: Type.Object({ code: Type.String() })

// 1.x
import { obj, str, opt, num } from '@earendil-works/pi-schema'
parameters: obj({ code: str(), timeoutMs: opt(num()) })
```

`pi-schema` 导出：`obj str num int bool arr map opt nullable union oneOf lit bytes bigint nul unknown recursive compile` 等。**没有 `Type`**。

### 2.4 provider 的自定义方式

```ts
import { createProvider } from '@earendil-works/pi-ai'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy'

const provider = createProvider({
  id: 'ollama',
  name: 'Ollama',
  baseUrl: 'http://127.0.0.1:11434/v1',
  models: [{ id: 'qwen2.5:7b', name: 'Qwen', contextWindow: 32768, maxTokens: 4096 }],
  api: openAICompletionsApi()
})
// provider 上有：getModels getAllModels stream streamSimple refreshModels filterModels
```

`exports` 里提供了 `./api/*` 和 `./providers/*` 通配，所以能精确只引两个 api 实现（体积关键，见 §5）。

### 2.5 本地端点仍需占位 Key（0.x 的坑还在）

```
streamSimple(model, ctx, { apiKey: '' })  → ERR: No API key for provider: ollama
streamSimple(model, ctx, {})              → ERR: No API key for provider: ollama
```

即便在 `createProvider` 里配了自定义 `auth.apiKey.resolve` 返回 `'local'`，**仍然报同样错**（实测）。说明 key 校验发生在 stream 函数入口、走的是另一条路径。

**结论**：UI 上必须给本地端点填一个占位 Key（`'local'`），输入框置灰。这条从 0.x 延续到 1.x，是稳定行为。

### 2.6 隐私：默认会往请求里塞归属头

```js
PI_ATTRIBUTION = { name: 'pi', url: 'https://pi.dev', categories: ['cli-agent'] }
DEFAULT_AGENT_IDENTITY = { attribution: PI_ATTRIBUTION }
```

`agent-loop.js` 每次请求都 `mergeClientIdentity(DEFAULT_AGENT_IDENTITY, config.identity)`。**一个标榜纯本地的浏览器，默认向用户的模型端点发送 `pi.dev` 归属信息是不合适的。**

必须显式关掉：

```ts
new Agent({ identity: { attribution: null }, ... })
```

> 这是选型时必须主动处理的一条，不关就等于给每个用户请求打上第三方标签。

---

## 3. 事件流（1.x 与 0.x 一致）

实测 faux provider 的完整序列：

```
agent_start → turn_start
→ message_start/end (user)
→ message_start → message_update ×N → message_end (assistant, toolCall)
→ tool_execution_start → tool_execution_end
→ message_start/end (toolResult)
→ turn_end
→ turn_start → message_start → message_update ×N → message_end
→ turn_end → agent_end
```

映射到 UI 的表与 0.x 相同，见 §6。

**1.x 新增的可观测点**：`tool_execution_end` 的 `result` 里带 `calls`（若有 code mode），字段 `{ name, status, durationMs }` —— **不含 args**。所以时间线 UI 要拿每条命令的参数，必须在我们自己实现的 `tool.execute` 里上报（见 codemode-spec §7）。

---

## 4. `pi-codemode`：本轮最重要的发现

### 4.1 它是什么

```
@earendil-works/pi-codemode@1.10.0
"Sandboxed JavaScript execution where the only capability is calling injected tools"
依赖：quickjs-wasi@3.6.2（622 KB 的 quickjs.wasm）
```

模型写一段 JS，跑在 **QuickJS（编译成 WebAssembly）** 里，脚本里唯一的能力是调用我们注入的工具。**嵌套工具调用不进入 LLM 上下文**，只有脚本输出和返回值进入 —— 这正好是我们 code mode 的定义。

它**不依赖任何其他 pi 包**，可以独立使用。

### 4.2 为什么这推翻了原方案：`node:vm` 根本不是安全边界

原计划（照抄 every-code）用 `node:vm` 做沙箱。实测逃逸：

```js
const ctx = vm.createContext({})

vm.runInContext('this.constructor.constructor("return process")()', ctx)
// → ❌ 成功，拿到完整 process 对象

vm.runInContext('this.constructor.constructor("return globalThis")()', ctx)
// → ❌ 成功

vm.runInContext('this.constructor.constructor("return Buffer")()', ctx)
// → ❌ 成功

// 最致命的：
process.env.MY_SECRET_KEY = 'sk-super-secret-12345'
vm.runInContext('this.constructor.constructor("return process")().env.MY_SECRET_KEY', ctx)
// → ❌❌ 读出 'sk-super-secret-12345'
```

**这意味着：如果模型被提示注入（网页内容里藏指令），它可以写一段 JS 逃出 `node:vm`，读出主进程 `process.env` 里所有 API Key，甚至拿到 `process.binding`。**

对一个「用户的 Key 存在本机、Agent 能读任意网页」的应用，这是**不可接受的**。Node 官方文档也明确写了 `node:vm` 不是安全机制。

`pi-codemode` 的实测对照：

```js
typeof require      → "undefined"
typeof process      → "undefined"
typeof fetch        → "undefined"
typeof WebAssembly  → "undefined"
typeof setTimeout   → "undefined"
this.constructor.constructor("return process")()  → script: process is not defined
```

死循环：`timeout: Execution timed out after 1000 ms`（实测耗时 1002ms，**硬超时**）
内存超限：`script: out of memory`（`memoryLimitBytes` 生效）

> **所以「彻底依赖 pi 生态」这件事，在沙箱这一环不是可选项，而是安全底线。** 自己写 QuickJS+WASM+worker 的成本远高于引入一个 MIT 包。

### 4.3 用法

```ts
import { CodemodeSandbox } from '@earendil-works/pi-codemode'

const sandbox = new CodemodeSandbox({
  timeoutMs: 60_000,
  memoryLimitBytes: 256 * 1024 * 1024,
  tools: [{
    name: 'browser',
    description: '执行一条浏览器命令',
    execute: async (args, { signal }) => {
      onStep({ name: 'browser', args })      // ← 我们自己上报，做时间线
      return runBrowserCommand(args, signal)
    }
  }]
})

const r = await sandbox.execute(`
  const s = await tools.browser({ command: 'snapshot' })
  text('页面标题：' + s.data.title)
  return s.data.title
`)
// r.ok / r.value / r.output / r.calls / r.storeWrites
await sandbox.close()
```

脚本内可用：`tools.<name>(args)`、`ALL_TOOLS`、`text()`、`image()`、`exit()`、`store()` / `load()`、`console.*`。
**没有**：定时器、`fetch`、`process`、`require`、模块、`WebAssembly`。

实测 `tools.browser({cmd:'snapshot'})` → host 侧 `execute` 收到 `{cmd:'snapshot'}`，JSON round trip。**无 schema 校验**，参数白名单要我们自己在校验。

### 4.4 Electron 打包要注意（README 明确写了）

> "By default `CodemodeSandbox` loads `quickjs-wasi/quickjs.wasm` from the installed package and starts the worker file... **Neither exists on disk when the host is bundled**, so pass both."

```ts
import { CodemodeSandbox, loadQuickJSWasm } from '@earendil-works/pi-codemode'

const sandbox = new CodemodeSandbox({
  tools,
  wasm: loadQuickJSWasm(pathToQuickJSWasm),          // 622 KB，要作为 extraResource 打进包
  workerUrl: new URL('./codemode-worker.js', import.meta.url)  // 单独一个 entry
})
```

`codemode-worker.js` 内容就一行：

```js
import '@earendil-works/pi-codemode/worker'
```

**这是 M3 的第一个打包坑**，提前在 `electron.vite.config.ts` 里配好。

### 4.5 体积

```
pi-codemode dist    688 KB
quickjs.wasm        622 KB
esbuild 打包产物     46 KB（wasm 走外部文件）
```

很轻。相比自研沙箱，这是纯赚。

---

## 5. 体积

### 5.1 安装体积

```
pi-codemode                      2.2 MB（含 quickjs-wasi）
pi-agent-core + pi-ai            109 MB
pi-agent-core + pi-ai + durable  147 MB
```

109 MB 的大头：`openai` 34M、`@anthropic-ai/sdk` 14M、`@google/genai` 13M、`web-streams-polyfill` 8.7M、`@smithy` 7.5M、`@aws-sdk` 7.1M。

### 5.2 打包后（esbuild，实测）

| 组合 | 产物 |
|---|---|
| `pi-codemode` | **46 KB** + 622 KB wasm |
| `pi-agent-core` + 两个 api 子路径 | **2.0 MB** |
| `pi-ai` 主入口 | ❌ 会拖进 google/aws/mistral 系 SDK |

必须 external 掉：

```js
external: [
  'electron',
  '@google/genai',
  '@aws-sdk/client-bedrock-runtime',
  '@aws-sdk/credential-provider-node',
  '@smithy/node-http-handler'
]
```

> `@earendil-works/pi-schema` **不能** external —— 它的 `exports` 没有 main 字段，CJS 下 `require` 会报 `ERR_PACKAGE_PATH_NOT_EXPORTED`。必须打进 bundle（实测可行）。

### 5.3 模块格式

三个包全是 `"type": "module"`、纯 ESM、无 CJS 出口。electron-vite 主进程默认 CJS，**必须让打包器把 ESM 打进 CJS bundle**（实测 `require('./out.cjs')` 正常）。不要为它把主进程改成 ESM。

---

## 6. 集成骨架

```ts
import { Agent } from '@earendil-works/pi-agent-core'
import { createProvider } from '@earendil-works/pi-ai'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy'
import { CodemodeSandbox } from '@earendil-works/pi-codemode'
import { obj, str, opt, num } from '@earendil-works/pi-schema'

const provider = createProvider({
  id: cfg.providerId,
  name: cfg.providerName,
  baseUrl: cfg.baseUrl,
  auth: { apiKey: { name: 'API Key', resolve: async () => ({ auth: { apiKey: cfg.apiKey || 'local' } }) } },
  models: [{ id: cfg.modelId, name: cfg.modelName, contextWindow: cfg.contextWindow, maxTokens: cfg.maxTokens }],
  api: cfg.protocol === 'anthropic' ? anthropicMessagesApi() : openAICompletionsApi()
})

const agent = new Agent({
  initialState: { systemPrompt: SYSTEM_PROMPT, model: provider.getModel(cfg.modelId) },
  streamFn: provider.streamSimple,          // ← 1.x 必填
  identity: { attribution: null },          // ← 关掉 pi.dev 归属头
  toolExecution: 'sequential',
  sessionId,
  maxRetryDelayMs: 30_000,
  convertToLlm: (msgs) => msgs.filter(isLlmMessage),
  beforeToolCall: gateByPermission,         // 粗粒度权限
  getApiKey: async () => cfg.apiKey
})

agent.state.tools = [browserCodemodeTool, planTool, taskTool]
// 执行能力 1 个（code mode 沙箱）；编排能力 2 个（plan / task），不进沙箱
```

### 事件 → UI

| AgentEvent | 渲染层动作 |
|---|---|
| `agent_start` / `agent_end` | 回合出现 / 收尾（结束后时间线保持可回看） |
| `message_start`（assistant） | 新建助手回合 |
| `message_update` + `text_delta` | 追加 Markdown 正文（流式光标） |
| `message_update` + `thinking_delta` | 追加思考块（默认折叠） |
| `tool_execution_start` | 按 `toolName` 分派：`codemode` → 时间线事件；`plan` → 计划卡；`task` → 子 agent 卡 |
| `tool_execution_update` | 事件展开参数 / 结果；code mode 逐条命令、子 agent 的嵌套事件都走这里 |
| `tool_execution_end` | 收尾：`isError` 决定 ✕ / ✓；`result.calls` 带步数与耗时；`task` 的 `result.steps` 回填子卡 |
| `turn_start` / `turn_end` | 多轮工具循环分界；同一回合内不新建气泡，只续接时间线 |

> **plan / task 是 Agent 层工具，不进沙箱**：它们的 `args` 直接带结构化的 todos / 子任务描述，
> 渲染层不必解析脚本；子 agent 内部事件以 `parentToolCallId` 标记，挂到对应子卡下。
### 中断

```ts
agent.abort()               // 触发 signal
await agent.waitForIdle()   // 等 agent_end 监听器全部落定
```

`signal` 必须一路传到 `sandbox.execute()`（它支持 `{ signal }`）和 `browser()`，否则点「停止」后脚本还会跑完。

---

## 7. 权限分层（`beforeToolCall` 粒度不够）

`beforeToolCall` 拿到的是**整段脚本**，看不到「第 5 条命令才越权」。所以两层：

| 层 | 位置 | 粒度 |
|---|---|---|
| 粗筛 | `Agent.beforeToolCall` | 整个 code mode 工具能不能用 |
| 细筛 | `CodemodeSandbox` 的 `tool.execute` 内 | 每一条 `browser()` 命令 |

实测 `beforeToolCall` 返回 `{ block: true, reason }` 后：工具不执行、loop 生成 `isError: true` 的 tool result、`reason` 原样回给模型。

细筛建议直接在 `tool.execute` 里做（而不是在沙箱脚本内），因为那里是 host 侧、能拿到完整上下文且不受沙箱限制。

---

## 8. 测试底座：`fauxProvider`

1.x 仍有，且实测可用：

```ts
import { fauxProvider } from '@earendil-works/pi-ai'

const faux = fauxProvider({ id: 'faux', models: [{ id: 'm', name: 'M' }] })
faux.setResponses([assistantWithToolCall, assistantText])
const agent = new Agent({ streamFn: faux.provider.streamSimple, ... })   // ← 注意是 .provider
```

不联网跑完整工具循环。可用于事件序列快照、权限拦截、中断三类单测。

**踩坑**：`fauxAssistantMessage` 这类 helper 在 1.x 主入口里没有导出（需手写 message 对象）；`faux.api` 是数组，`faux.provider.streamSimple` 才是流函数。

---

## 9. 风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| **1.x 破坏性重构刚发生** | 从 0.x 抄的代码全部失效 | 锁精确版本 `1.10.0`；不写 `^`；升级走单独 PR + 全量跑 faux 快照 |
| **`pi-durable` 标 Experimental** | 若将来依赖它，API 随时变 | 本期不引入；只借鉴其 code mode 断点续跑思路 |
| **纯 ESM** | 主进程接入失败 | 打包成 CJS（已验证）；`electron.vite.config.ts` 固化 external |
| **体积 109 MB** | 安装包变大 | 只引两个 api 子路径（→ 2.0 MB）；builder 排除 `@google`、`@aws-sdk`、`@smithy` |
| **`pi-schema` 不能 external** | CJS require 报 `ERR_PACKAGE_PATH_NOT_EXPORTED` | 打进 bundle |
| **默认发 `pi.dev` 归属头** | 隐私定位受损 | `identity: { attribution: null }`，并加用例验收 |
| **wasm / worker 打包后找不到** | 沙箱启动失败 | `wasm` + `workerUrl` 显式传入；wasm 作为 extraResource |
| **本地端点必须给占位 Key** | 用户以为留空可用 | UI 自动填 `local` 并置灰说明 |
| **`tool_execution_end` 不含 args** | 时间线缺参数 | 在 `tool.execute` 里自己上报 `onUpdate` |
| **`thinkingFormat` 不配思考失效** | 小模型推理打折 | 按 baseUrl/模型名推断，允许覆盖 |

---

## 10. 落地清单

```
package.json                       # 锁三个包到 1.10.0
electron.vite.config.ts            # external 5 项；多入口 codemode-worker
electron-builder.yml               # extraResources: quickjs.wasm
src/main/agent/
├── index.ts                       # 会话 → Agent 实例注册表
├── provider.ts                    # Provider 配置 → createProvider（§6）
├── events.ts                      # AgentEvent → IPC 载荷
├── permission.ts                  # beforeToolCall 粗筛
├── browser-agent.ts               # 浏览器命令（Electron CDP）
├── browser-cdp.ts                 # debugger.attach
└── tool/builtin/
    └── tools/browser_codemode.ts  # AgentTool（若走 code mode 沙箱）
```
