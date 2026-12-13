# 橙子browser · 本地 Agent 的 Code Mode 规范

> 适用版本：v0.1（M3 起）
> **沙箱：`@earendil-works/pi-codemode@1.10.0`（QuickJS-WASM）**
> **Agent 底座：`@earendil-works/pi-agent-core@1.10.0`**（选型与实测见 `docs/agent-stack.md`）
> 一句话：**模型只拿一个工具 `browser_codemode`，靠写一段 JS 一次跑完多步**，不再给 29 个细粒度工具。
>
> ⚠️ **不再用 `node:vm`**。实测 `node:vm` 可被 `this.constructor.constructor("return process")()` 逃逸，
> 直接读出主进程 `process.env` 里的 API Key（详见 agent-stack §4.2）。必须用 pi-codemode。

---

## 0. 在 pi 生态上怎么挂

| 本规范的部件 | 落在哪里 |
|---|---|
| 工具定义 | `AgentTool`（`parameters` 用 `@earendil-works/pi-schema` 的 `obj/str/opt`） |
| 工具执行 | `execute(id, params, signal, onUpdate)` |
| 脚本沙箱 | `CodemodeSandbox`（QuickJS-WASM，worker 线程） |
| 脚本内命令 | `tools.browser(args)` → host 侧 `execute` |
| 逐条命令上报 | 在 `tools.browser` 的 `execute` 里调 `onUpdate` |
| 粗粒度权限 | `Agent` 构造项 `beforeToolCall` |
| 细粒度权限 | `tools.browser` 的 `execute` 内逐条检查 |
| 中断 | `Agent.abort()` → `signal` → `sandbox.execute({ signal })` |
| 会话 | 一个会话一个 `Agent` 实例 + 一个 `CodemodeSandbox` + 一个**独占标签** + 一个**串行队列** |

> 并发与冲突控制（多会话 / 多窗口 / 定时任务）单独成文：**`docs/concurrency.md`**。
> 核心四条：① 一标签一会话 + `--pin-tab` ② 会话内写命令串行 ③ 淘汰不碰别人在用的标签 ④ 资源锁 + TTL。

```ts
// src/main/agent/tool/builtin/tools/browser_codemode.ts
import { obj, str, opt, num } from '@earendil-works/pi-schema'
import { CodemodeSandbox, loadQuickJSWasm } from '@earendil-works/pi-codemode'

export const browserCodemodeTool: AgentTool = {
  name: 'browser_codemode',
  label: '操作浏览器',
  description: CODEMODE_DESCRIPTION,        // §8
  parameters: obj({ code: str(), timeoutMs: opt(num()) }),
  executionMode: 'sequential',
  async execute(toolCallId, params, signal, onUpdate) {
    const sandbox = new CodemodeSandbox({
      timeoutMs: Math.min(params.timeoutMs ?? 60_000, 120_000),
      memoryLimitBytes: 256 * 1024 * 1024,
      wasm: loadQuickJSWasm(WASM_PATH),      // §4.4 打包坑
      workerUrl: WORKER_URL,
      tools: [{
        name: 'browser',
        description: '执行一条浏览器命令',
        execute: async (args) => {
          assertAllowed(args)                // 白名单 + 细粒度权限
          onUpdate?.({ content: [], details: { step: { name: 'browser', args } } })
          return runBrowserCommand(args, signal)
        }
      }]
    })
    try {
      return await sandbox.execute(params.code, { signal })
    } finally {
      await sandbox.close()
    }
  }
}
```

> 与 every-code 的差异：`BuiltinToolDefinition.run(args, ctx)` → `AgentTool.execute(id, params, signal, onUpdate)`；
> 沙箱从 `node:vm` 换成 `CodemodeSandbox`；参数 schema 从 typebox 换成 `pi-schema`。

---

## 1. 为什么是 code mode（写进代码注释的决策记录）

| | 细粒度工具（agent-browser MCP 原样） | code mode |
|---|---|---|
| 工具数 | 29 个 | **1 个** |
| schema 成本 | 约 2.2 万 token（每次请求都付） | **约 230 token** |
| 一次搜索任务 | snapshot → click → fill → press → wait → get ×N，每次一个模型往返 | **1 次调用**，脚本里 6 行 |
| 中间结果 | 每步的完整返回值都进上下文 | 只回 `emit()` 出来的结论 |
| 循环/分支 | 模型反复决策，易漂移 | 脚本里写 `for`，确定性执行 |
| 失败恢复 | 模型看到错误再调一次 | 抛错中断，错误里带第几步、哪条命令 |

结论：**本地小模型（7B–32B）尤其吃这套** —— 工具选择是它们最弱的一环，把「选工具」变成「写代码」后准确率明显上升，且上下文不会被中间步骤撑爆。

---

## 2. 执行工具契约（`codemode` 是唯一暴露的执行工具）

### 2.1 定义

```ts
name: 'browser_codemode'
label: '操作浏览器'
parameters: obj({
  code: str(),                  // 必填，要执行的 JS，可用 await
  timeoutMs: opt(num())         // 可选，整段超时，默认 60000，上限 120000
})
executionMode: 'sequential'
```

**实测确认**：只挂 `codemode`（该用例不触发 plan / task）时，一次 `prompt()` 只产生一次 `tool_execution_start/end`，脚本里跑 6 条命令仍然是 1 次往返。

### 2.2 沙箱全局（只有这 4 个）

| 名称 | 签名 | 说明 |
|---|---|---|
| `browser` | `(...args) => Promise<{ok, data, error, ms}>` | 执行一条 agent-browser 命令；**失败抛错中断脚本** |
| `emit` | `(value) => void` | 输出结论，可多次调用，全部按顺序回显 |
| `sleep` | `(ms) => Promise<void>` | 上限 10000ms，超出按 10000 处理 |
| `console` | `log/info/warn/error` | 进日志，`[warn]`/`[error]` 带前缀；不直接返回给模型 |

**没有**（pi-codemode 默认就不给）：`require`、`process`、`fs`、`fetch`、`import`、`setTimeout`、`WebAssembly`。
实测 `typeof process === 'undefined'`、`this.constructor.constructor("return process")()` 抛 `process is not defined`。

**实现方式**：全部走 `CodemodeSandbox` 的 `globals`（而不是 `tools`），并用 **`spread: true`** —— 这样
`execute` 收到的是完整实参数组，我们规范里的位置参数写法 `browser("fill", "#q", "x", {opts})` 能原样保留：

```ts
new CodemodeSandbox({
  timeoutMs, memoryLimitBytes: 256 * 1024 * 1024,
  tools: [],
  globals: [
    { name: 'browser', spread: true, execute: async (args) => runBrowserCommand(args) },
    { name: 'emit',    spread: true, execute: async (args) => collect(args) },
    { name: 'sleep',   spread: true, execute: async ([ms]) => { /* 宿主侧 setTimeout */ } },
  ]
})
```

实测脚本：`browser("fill", "#q", "本地大模型推荐", { timeoutMs: 5000 })`
→ 宿主收到 `['fill', '#q', '本地大模型推荐', { timeoutMs: 5000 }]`。✅

> 为什么用 `globals` 而不是 `tools`：`tools.<name>(args)` 只收一个对象，会把我们的位置参数风格强行改成
> `{command, args}`，已有的提示词与示例全部要重写。`globals` 更贴合原设计，且 `globals` 的调用不记录到
> `result.calls` —— 反正我们要的是自己上报的事件流，不靠它。

> `sleep` 必须由宿主实现：pi-codemode 沙箱内**没有定时器**，`setTimeout` 是 undefined。

### 2.3 参数形态

```js
await browser("snapshot")                                  // 位置参数
await browser("fill", "#q", "本地大模型推荐")                 // 多个位置参数
await browser("type", "#q", "hi", { stdin: "y" })           // 末位对象 = 控制项
await browser("bash", "cmd", { timeoutMs: 20000 })          // 覆盖单步超时
```

末位对象只认 `{ stdin?, timeoutMs? }`，其余键忽略（防止模型臆造参数）。

### 2.4 返回值与错误

成功：`{ ok: true, data: <命令原始返回>, error: '', ms: 123 }`
失败：**直接 `throw new Error(...)`**，消息形如

```
第 3 步失败：browser("click", "@e9") -> ref @e9 已过期，先 browser("snapshot") 重新取
```

抛错即中断整个脚本 —— 这是刻意的：让模型看到确切的失败点，而不是带着脏状态继续跑。

---

## 3. 命令白名单

`browser()` 只接受下列首词。**未知命令直接拒绝**，不做「猜一个相近的」兜底。

### 3.1 读页面
`snapshot`（`-i` 只列可交互）、`get title|url|value|text|html|count <sel>`、`get attr <sel> <name>`、`eval <js>`、`console`、`errors`、`network requests`

### 3.2 交互
`click`、`dblclick`、`check`、`uncheck`、`select`、`fill`、`type`、`press`、`scroll`、`scrollintoview`

### 3.3 导航
`open`、`goto`、`back`、`forward`、`reload`、`wait`（`--text` / `--load networkidle` / 毫秒数）

### 3.4 标签（**不走 CLI，交给应用**）
`tab list | tab new <url> | tab close [序号|tabId] | tab <序号|tabId>`

> Electron 的 CDP **不支持 `Target.createTarget` / `Target.closeTarget`**。
> 一旦放给 CLI 的 `tab new` 就会报 `Not supported`。所以在 `browser()` 里拦截 `tab` 首词，
> 转调应用自己的 `createBrowserTabFromTool` / `closeBrowserTabFromTool` / `listBrowserTabsFromTool`。

### 3.5 其它
`close`、`screenshot <绝对路径>`

### 3.6 必须剥离的参数（安全边界）

模型常会自作主张加这些全局参数，**一律剥离，不许覆盖**：

| 参数 | 为什么 |
|---|---|
| `--cdp <port>` | 必须用应用注入的端口，否则模型可能连到别的调试端口 |
| `--session <name>` | 必须用应用注入的 session |
| `--target <id>` | 必须用「用户正在看的那个标签」 |

剥离后如果命令仍可执行就执行，不可执行则报错说明。

---

## 4. 执行限额（全部硬编码，不给模型改）

| 项 | 值 | 超限行为 |
|---|---|---|
| 整段脚本超时 | 默认 60s，最大 120s | 中断，返回「脚本整体超时（60000ms）」 |
| 同步代码上限 | 5s | `vm` 的 `timeout` 兜底死循环 |
| 单条命令超时 | 45s（可用 `{timeoutMs}` 下调，不可上调） | 该步失败并抛错 |
| 命令条数 | 60 条 | 第 61 条抛「脚本超过 60 条命令上限，请拆成多次调用」 |
| `emit` 条数 | 40 条 | 只保留最近 40 条 |
| 输出总字符 | 20000 | 超出截断并标注 |
| `sleep` 单次 | 10000ms | 静默截断 |

---

## 5. 绑定标签（会话独占，见 `docs/concurrency.md`）

> ⚠️ 本节已按并发场景重写。**原设计「总是绑用户当前激活标签」会导致多会话互抢，实测会出现
> 绑定失败后静默新建标签并返回成功的假成功**（详见 concurrency.md §2.2）。

### 5.1 分配规则

| 场景 | 分配方式 |
|---|---|
| 用户说「帮我操作这个页面」 | 绑当前激活标签；若已被别的会话占用 → 提示占用者，**不抢** |
| 用户说「帮我查一下 X」 | 新建专用标签 |
| 定时任务 | 永远新建（或复用本任务自己的）后台标签 |

拿到 `targetId` 后：

```bash
agent-browser --session <会话专属 session> --pin-tab tab <targetId>
```

**`--pin-tab` 必须始终开启**：绑定的标签没了就硬失败，不会静默落到别的标签上。

### 5.2 会话 ↔ 标签映射

```ts
interface SessionBinding {
  sessionId: string          // Agent 会话 id
  cliSession: string         // agent-browser --session 值（每个会话唯一）
  tabId: string              // 应用内部标签 id
  targetId: string | null    // CDP targetId
}
```

一个会话一个 `cliSession`，存续期内**不换标签**。绑定失败时的提示必须是人话：

> 这个标签正在被「查机票」会话使用。你可以：① 等它结束 ② 在新标签里操作 ③ 强制接管（会让那个会话失败）

### 5.3 写命令串行

同一会话内的写命令必须串行（实测：并发两条 `open` 会**两条都报成功但只一条生效**）：

```ts
if (READONLY_COMMANDS.has(cmd)) return runBrowserCommand(args)   // 只读可并发
return sessionQueue.run(() => runBrowserCommand(args))           // 写操作排队
```

### 5.4 跨调用不丢绑定

上一次调用 `tab new` 建出来的标签可能被其他会话/面板挤到后面，所以每次 `run()` 开头确认一次绑定（同 port+session+target 的重复绑定要跳过，省一次 CLI 调用）。

---

## 6. 页面在后台时的降级（这一节是踩坑记录，别删）

`WebContentsView` 没显示该标签时，视口是 **0×0**，真实鼠标事件会被丢弃。CLI 会**等 5 秒再默默返回成功** —— 结果就是「点了等于没点」，模型还以为成功了。

处理规则：

| 命令 | 后台时的行为 | 时间线标注 |
|---|---|---|
| `click` / `dblclick` / `check` / `uncheck` / `select` | 改走 `eval` 脚本触发（`el.click()` / 设 `checked` + 派发 `input`/`change` / 设 `value` + 派发 `change`） | 「（页面在后台，改用脚本触发）」 |
| `@ref` 形式的选择器 | 后台时 `@ref` 不被 DOM 认，先 `snapshot` 拿 `{role, name}` 再按角色+名称反查 | 同上 |
| `screenshot` | 自动改 `--full` 整页截图（普通截图会卡满 30s 再报 `os error 35`） | 「（页面在后台，视口为 0，自动改整页截图）」 |
| `screenshot` 报 `os error 35` | 无条件重试一次整页截图 | 「（普通截图失败，改整页截图重试）」 |
| `eval` 取布局值 | **不可信**（`innerWidth` 为 0） | 提示里说明 |

导航类命令（`open`/`goto`/`back`/`forward`/`reload`/`tab`）跑完要**清掉「是否隐藏」的缓存**，因为页面可能重新可见。

---

## 7. 时间线 UI 契约（渲染层要什么）

一次 `codemode` 调用 = 助手回合里的一条时间线，脚本展开的每条命令 = 时间线上的**一条事件**（一行，可展开）。
**实现路径**：`execute()` 里每跑完一条命令就调一次 `onUpdate()`，pi-agent 会把它变成 `tool_execution_update` 事件，渲染层据此追加事件行。

```js
// 模型写的一段 code
const s = await browser("snapshot")
await browser("fill", "@e12", "本地大模型推荐")
await browser("press", "Enter")
await browser("wait", "--load", "networkidle")
const t = await browser("get", "text", ".result")
emit({ origin: s.data.origin, first: t.data })
```

对应渲染（同一回合的一条时间线）：

```
● 读取页面结构   snapshot -i             312 节点 · 0.4s  ⌄
│   ├ 调用  browser("snapshot", "-i")
│   └ 结果  48 个可交互 · 命中 @e12
● 输入关键词     fill @e12 "…"           8 个字符 · 0.2s  ⌄
● 提交搜索       press Enter             导航至 /?q=…  0.3s  ⌄
● 等待加载       wait --load networkidle networkidle    0.7s  ⌄
● 读取结果       get text .result        1 条结果        0.1s  ⌄
```

硬性要求：
1. **每行摘要显示真实参数**（`browser()` 收到的参数原样），自然语言动词 + 等宽参数，不要只写「正在点击」；
2. 失败的事件变红并显示 `error` 首行，展开可看全文；后续事件不出现；
3. `emit` 的内容进入助手正文，**不单独占事件行**；事件行只显示结果预览；
4. 事件默认收起、可逐条展开；运行中当前事件展开，结束后全部收起但可回看；
5. 每条事件耗时来自 `ms`；回合总耗时取脚本实际耗时，显示在回合头部；
6. `plan` / `task` 不走这条时间线，分别渲染成计划卡 / 子 agent 卡（见 `docs/agent-ui-spec.md` §5–§6）。

---

## 8. 系统提示词要点（写死在工具 description 里，约 230 token）

必须包含、且**只有**这些：

1. 一句话说明：脚本里每次 `await browser(命令, ...参数)`，用 `emit` 输出结论，可多次；
2. `browser()` 返回 `{ok, data, error}`，**失败会抛错中断脚本**；
3. 参数末位可传 `{ stdin, timeoutMs }`；
4. 常用命令清单（一节 3 的压缩版，单行）；
5. 后台页面降级说明（一节 6 的用户可读版）；
6. 沙箱只有 `browser/emit/sleep/console`，**没有 require/process/fs**，读写文件用别的工具；
7. 相对路径按工作目录解析，截图建议绝对路径；
8. 不确定用法时先 `await browser("skills","get","core")` 读官方手册；
9. **不要传 `--cdp` / `--session`**，应用已注入。

> 反面教材：把这些写成 3000 字的手册。小模型读不完，大模型浪费上下文。

---

## 9. 沙箱安全边界（已实测，不是理论）

`CodemodeSandbox` 是 QuickJS 编译到 WebAssembly、跑在 worker 线程里，**不是同进程 `node:vm`**。

| 断言 | 实测结果 |
|---|---|
| `typeof require` | `"undefined"` ✅ |
| `typeof process` | `"undefined"` ✅ |
| `typeof fetch` | `"undefined"` ✅ |
| `typeof WebAssembly` | `"undefined"` ✅ |
| `typeof setTimeout` | `"undefined"` ✅ |
| `this.constructor.constructor("return process")()` | 抛 `script: process is not defined` ✅ |
| 死循环 `while(true){}` | `timeout: Execution timed out after 1000 ms`，实测 1002ms 硬断 ✅ |
| 内存炸弹 | `script: out of memory`（`memoryLimitBytes` 生效） ✅ |
| 不能连别的浏览器 | 剥离 `--cdp` / `--session` / `--target`（我们的参数白名单） |
| 不能越权写文件 | 沙箱无 fs；`screenshot` 路径由应用解析 |

### 对照：`node:vm` 实测逃逸（为什么必须换）

```js
const ctx = vm.createContext({})
vm.runInContext('this.constructor.constructor("return process")()', ctx)     // ❌ 拿到 process
vm.runInContext('this.constructor.constructor("return globalThis")()', ctx)  // ❌ 拿到 globalThis
vm.runInContext('this.constructor.constructor("return Buffer")()', ctx)      // ❌ 拿到 Buffer

process.env.MY_SECRET_KEY = 'sk-super-secret-12345'
vm.runInContext('this.constructor.constructor("return process")().env.MY_SECRET_KEY', ctx)
// ❌❌ 读出 'sk-super-secret-12345'
```

模型能读任意网页 ⇒ 网页内容里的提示注入 ⇒ 模型写这段 JS ⇒ **所有 API Key 泄露**。
这是选 `pi-codemode` 而非自写 `node:vm` 沙箱的唯一理由，也是充分理由。

> 仍不是绝对安全：QuickJS 本身若有漏洞仍可能逃逸（但概率与成本远高于 `node:vm` 的原型链逃逸）。
> 沙箱的定位从「防误用」升级为「防恶意」，但 M5 仍建议把整个 agent 进程与浏览器进程做 OS 级隔离（见 §11）。

---

## 10. 与权限分级的关系（M4）

**两层校验，缺一不可**：

**第一层 · 粗筛（`beforeToolCall`）** —— 整个 code mode 工具能不能用：

```ts
beforeToolCall: async (ctx) => {
  const code = String((ctx.args as any)?.code ?? '')
  // 完全只读场景下连工具都不开
  if (readOnlyMode && /"eval"/.test(code)) {
    return { block: true, reason: '只读模式下不能执行脚本' }
  }
}
```

实测：返回 `{ block: true, reason }` 后工具**不执行**，loop 生成 `isError: true` 的 tool result，`reason` 原样回给模型。

**第二层 · 细筛（`browser()` 内逐条）** —— 脚本第 5 条命令才越权的情况，粗筛看不到：

| 权限 | 影响哪些命令 |
|---|---|
| 读页面 | `snapshot` / `get` / `eval`（只读）/ `console` / `errors` / `network` |
| 点击 / 输入 | `click` `dblclick` `check` `uncheck` `select` `fill` `type` `press` `scroll*` |
| 执行脚本 | `eval`（含 `hiddenAction` 降级出来的 eval 路径） |
| 新标签 | `tab new` |
| 导航 | `open` `goto` `back` `forward` `reload` |

权限检查放在**每条命令执行前**，不是整段脚本开跑前 —— 这样中途关掉某权限能立刻生效。
被拒绝时抛错：`第 N 步被拒绝：当前未开启「执行脚本」权限`。

---

## 11. 后续可选项（先不做，留痕）

- **进程隔离**：把脚本搬到 `utilityProcess`，用 `postMessage` 回调主进程执行 `browser()`，彻底挡住 `vm` 逃逸。代价是每步多一次 IPC。
- **预热绑定**：应用启动时就把 `tab <targetId>` 绑好，省掉首次调用的 200ms。
- **命令结果裁剪**：`snapshot` 动辄上万字符，可只回 `refs` 摘要 + 前 N 个节点，需要细节时让模型再 `get`。
- **脚本模板**：常用流程（搜索并取前 N 条、填表提交、翻页抓列表）做成 `skills`，模型 `await browser("skills","get","search")` 直接套。

---

## 12. 落地清单（M3 要写的文件）

```
src/main/agent/tool/builtin/tools/browser_codemode.ts   # AgentTool 定义（pi-schema 参数）+ 绑定 targetId + 起 CodemodeSandbox
src/main/agent/tool/builtin/lib/browser/commands.ts     # 命令白名单 + 参数校验 + 细粒度权限 + 后台降级
src/main/agent/tool/builtin/lib/browser/exec.ts         # CLI 调用封装、参数归一化、输出截断
src/main/agent/codemode-worker.ts                       # 一行：import '@earendil-works/pi-codemode/worker'
```

**原样搬**：`exec.ts` 的 CLI 调用封装、参数归一化、输出截断，以及 `commands.ts` 的命令白名单、tab 拦截、后台降级逻辑。
**必须重写**：
1. 工具签名 —— `run(args, ctx)` → `execute(id, params, signal, onUpdate)`；参数从数组改成 `pi-schema` 的 `obj/str/opt`；
2. 沙箱 —— `node:vm` → `CodemodeSandbox`（`globals` + `spread: true` 保住位置参数写法，见 §2.2）；
3. `tabHost()` 里的 `create/close/list` 接到橙子browser 自己的 `TabManager`；
4. 每步结果通过 `onUpdate` 推给 pi-agent，而不是只在最后拼一段字符串返回；
5. `sleep` 要宿主侧实现（沙箱内无定时器）。
**必须传下去**：`execute` 的 `signal` → `sandbox.execute(code, { signal })` → `browser()`。否则点「停止」后脚本还会跑完。
**打包必须做**：`wasm: loadQuickJSWasm(WASM_PATH)` + `workerUrl`（否则打包后沙箱启动失败）；wasm 作为 extraResource 进安装包。
