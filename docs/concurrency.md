# 橙子browser · 并发与冲突控制

> 状态：已实测（agent-browser + CDP，macOS 26.6.2 / Chrome 158）
> 适用范围：多 Agent 会话、多窗口、定时任务同时操作浏览器
> 相关：`docs/agent-stack.md`（Agent 底座）、`docs/codemode-spec.md`（工具层）

---

## 0. 一句话结论

**并发不是靠「小心」解决的，靠四道闸门，缺一条就会出现静默错误：**

| 闸门 | 作用 | 不加会怎样 |
|---|---|---|
| ① 标签独占（`--pin-tab` + 一标签一会话） | 两个会话不碰同一页 | 一个会话的导航把另一个的页面顶掉 |
| ② 会话内串行队列 | 同一会话的命令不并发 | 两条命令都报成功，只有一条生效（**丢失更新**） |
| ③ 标签归属与淘汰保护 | 别的会话不会把你在用的标签挤掉 | 跑到一半标签被淘汰，报 `tab_gone` |
| ④ 资源锁（全局单例 / 域名锁） | 定时任务、多窗口共享同一浏览器时排队 | 多任务同时抢同一账号、同一表单 |

**最危险的不是报错，是「报成功但没做」** —— 见 §2.2、§3.2 的实测证据。

---

## 1. 并发面到底有几层

```
┌─────────────────────────────────────────────────────────────┐
│ 进程                                                         │
│  ├─ 窗口 A ── 会话 1 (Agent) ── sandbox ── browser() ──┐     │
│  │          会话 2 (Agent) ── sandbox ── browser() ──┤     │
│  ├─ 窗口 B ── 会话 3 (Agent) ── sandbox ── browser() ──┤     │
│  └─ 定时任务 ─ 会话 4 (Agent) ── sandbox ── browser() ──┤     │
│                                                        ↓     │
│                              ┌──────────────────────────┐    │
│                              │ agent-browser CLI 进程池 │    │
│                              │  --session 决定隔离域     │    │
│                              └──────────────────────────┘    │
│                                        ↓ CDP                 │
│                              ┌──────────────────────────┐    │
│                              │ Electron / Chromium       │    │
│                              │  WebContentsView per tab  │    │
│                              └──────────────────────────┘    │
└─────────────────────────────────────────────────────────────┘
```

四层各自的冲突源：

| 层 | 冲突源 | 现状 |
|---|---|---|
| **会话之间** | 两个 Agent 操作同一标签 | ❌ 现有文档没覆盖（本文解决） |
| **会话内部** | 同一 Agent 的多条 `browser()` 并发 | ⚠️ `executionMode: 'sequential'` 只管工具调用，不管脚本内 `Promise.all` |
| **标签池** | `BROWSER_MAX_TABS=8` 按 `createdAt` 淘汰 | ❌ **淘汰不区分归属，会淘汰别的会话正在用的标签** |
| **进程/数据** | 定时任务 + 多窗口共享 CDP 状态文件、配置、会话存储 | ❌ 未设计 |

---

## 2. 实测：agent-browser 的隔离语义

> 测试环境：独立 Chrome `--remote-debugging-port=19334`，`agent-browser` 通过 `--cdp` 连接。

### 2.1 `--session` 是有效的**操作**隔离域（但不隔离 cookie）

> ⚠️ **更正（早期版本写错了）**：下文曾写「每个 session 有自己的 cookie 域」——**这是错的**。
> `--session` 只是给外部 CLI 一个**操作句柄**，用于标签绑定与命令归属，
> **它不创建 cookie 容器**。所有标签共用同一个 `persist:everycode-browser` 分区，
> 所以 `--session b` 打开同一站点会看到 `--session a` 的登录态。
> 真正的账号隔离靠 **profile 分区**，见 `docs/profile-partition.md`。

```bash
agent-browser --cdp 19334 --session a open https://example.com
agent-browser --cdp 19334 --session b open https://example.org
```

结果：**标签绑定各自独立，互不干扰**

```
a url: https://example.com/
b url: https://example.org/
```

**但**：如果两者都打开同一站点，它们共享 cookie（同一分区）。要分开登录，必须用不同 profile。

每个 session 有自己的标签绑定与 `@ref` 编号。这是并发的**第一道闸门**。

> **注意**：session **不隔离 cookie**。账号隔离是 profile 的职责，
> 两个正交概念：session = 操作域，profile = 登录身份。详见 `docs/profile-partition.md`。

### 2.2 绑定冲突：`tab_locked` 会报错，但**随后静默降级**

两个 session 绑同一标签：

```bash
agent-browser --cdp 19334 --session a tab <targetId>   # ✓
agent-browser --cdp 19334 --session b tab <targetId>   # ✗ tab_locked: tab ... is pinned by session 'a'
```

报错是对的。**但接着执行 `open` 时**：

```bash
# 两个 session 并发导航同一标签
A: 840ms ✓ Example Domain
B: 814ms ✓ Example Domain     ← B 明明绑定失败了，却报成功
```

查最终状态才发现真相：

```
t1 5AF3808BD4 active=true  https://example.com/?from=A   ← A 的目标
t2 B937FCF5D1 active=false https://example.com/          ← B 偷偷新建的
t3 42C2A0CF1E active=false https://example.org/?from=B   ← B 实际落在这里
```

**B 绑定失败后自动新建了一个标签，然后在新标签上执行，并返回成功。**
模型以为自己在操作用户看的那个页面，实际在另一个标签上操作。

> 这就是为什么 §0 说「最危险的是报成功但没做」。**必须用 `--pin-tab` 让绑定失败变成硬失败**：

```bash
agent-browser --session s4 --pin-tab get url
# → ✗ CDP error (Target.createTarget): Not supported   ← 硬失败，不会偷偷新建
```

### 2.3 `--pin-tab` + 一标签一会话 = 完全隔离（已验证）

```bash
# 每个会话建自己的标签
for s in x y z; do
  agent-browser --cdp 19334 --session $s tab new "https://example.com/?s=$s"
done

# 并发导航，各自 --pin-tab
x: 1014ms ok=true ✓ Example Domain
y: 1014ms ok=true ✓ Example Domain
z: 1022ms ok=true ✓ Example Domain
总耗时: 1023 ms        ← 并行生效，不是串行

# 校验互不干扰
x → https://example.org/?final=x
y → https://example.org/?final=y
z → https://example.org/?final=z
```

三个会话并发，各自结果正确，且**总耗时约等于单条**，说明真并行。

### 2.4 会话内并发写：**会丢失更新**

同一 session 并发两条 `open`：

```bash
A: ok=true ✓ Example Domain     # 开 https://example.com/?A
B: ok=true ✓ Example Domain     # 开 https://example.net/?B
最终: https://example.net/?B     ← 只有 B 生效，A 被覆盖
```

**两条都报成功，A 的结果被静默丢弃。**

> 注意 `toolExecution: 'sequential'` **解决不了这个** —— 它只保证「多个工具调用」不并行，
> 但一个 code mode 脚本内部完全可以写 `await Promise.all([browser('open', a), browser('open', b)])`。
> 必须在 `browser()` 实现里加串行队列。

### 2.5 只读并发是安全的

```bash
# 同 session 并发 4 条只读
1..4: ok=true https://example.org/?final=x   # 全部正确，7ms
```

只读命令（`get`/`snapshot`/`read`/`screenshot`）可以并发，不必串行。

---

## 3. 四个必须解决的冲突

### 3.1 会话 ↔ 标签：一标签一所有者

**规则：一个 Agent 会话独占一个标签，标签的 `ownerSessionId` 在会话存续期内不变。**

```ts
interface Tab {
  id: string
  view: WebContentsView
  ownerId: number          // 宿主窗口 webContents id（已有）
  ownerSessionId: string   // ← 新增：Agent 会话 id（无 Agent 操作时为 null）
  createdAt: number
  lastUsedAt: number       // ← 新增：淘汰排序用，替代 createdAt
}
```

**标签分配策略**（三选一，按用户意图）：

| 场景 | 分配方式 |
|---|---|
| 用户说「帮我操作这个页面」 | 绑定用户当前激活标签；若已被别的会话占用 → **提示占用者，不抢** |
| 用户说「帮我查一下 X」 | 新建专用标签，会话结束（或闲置 N 分钟）后释放 |
| 定时任务 | 永远新建专用标签，且优先复用该任务自己的历史标签 |

**占用冲突的用户可见提示**（不能只写日志）：

> 这个标签正在被「查机票」会话使用。你可以：
> ① 等它结束 ② 在新标签里操作 ③ 强制接管（会让那个会话失败）

### 3.2 会话内部：串行队列

```ts
class SessionBrowserQueue {
  private tail: Promise<unknown> = Promise.resolve()

  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn)   // 前一条失败也继续排队
    this.tail = next.catch(() => {})      // 不让失败污染队列
    return next
  }
}
```

在 `browser()` 实现里：

```ts
async function browser(...args) {
  const [cmd] = args
  if (READONLY_COMMANDS.has(cmd)) return runBrowserCommand(args)   // 只读可并发
  return sessionQueue.run(() => runBrowserCommand(args))           // 写操作串行
}
```

**`READONLY_COMMANDS`**：`get` / `snapshot` / `read` / `screenshot` / `pdf` / `tab list` / `eval`（⚠️ `eval` 可能写，保守起见归入串行）

> 串行范围是**单会话**，不是全局。跨会话并行靠 §2.3 的独立标签。

### 3.3 标签淘汰：不能淘汰别人在用的

**现有逻辑的问题**（`every-code/src/main/browser/index.ts`）：

```ts
function evictOldest(ownerId: number): void {
  const mine = Array.from(tabs.values())
    .filter((tab) => tab.ownerId === ownerId)     // ← 只按窗口归属
    .sort((a, b) => a.createdAt - b.createdAt)    // ← 按创建时间
  while (mine.length >= BROWSER_MAX_TABS) {
    disposeTab(mine.shift()!)                     // ← 可能淘汰别的会话正在操作的标签
  }
}
```

同一窗口里会话 A 在用 tab1，会话 B 新建 8 个标签 → tab1 被淘汰 → A 的下一条命令报 `tab_gone`。

**改法**：

```ts
function evictOldest(ownerId: number, forSession: string | null): void {
  const candidates = Array.from(tabs.values())
    .filter((tab) => tab.ownerId === ownerId)
    .filter((tab) => tab.ownerSessionId === null || tab.ownerSessionId === forSession)
    .sort((a, b) => a.lastUsedAt - b.lastUsedAt)   // 用最近使用时间，不是创建时间

  while (countFor(ownerId) >= BROWSER_MAX_TABS && candidates.length) {
    disposeTab(candidates.shift()!)
  }
  if (countFor(ownerId) >= BROWSER_MAX_TABS) {
    throw new Error(`标签已达上限（${BROWSER_MAX_TABS}），且都在被其他会话使用。请先关闭一些标签。`)
  }
}
```

三条改动：
1. **不淘汰 `ownerSessionId` 为别人且未过期的标签**
2. 排序用 `lastUsedAt`（每次 `browser()` 触达时更新），而不是 `createdAt`
3. 实在腾不出位置时**明确报错**，不静默淘汰

> `BROWSER_MAX_TABS` 建议从 8 提到 **16**。8 个标签在多会话场景下太容易触发。

### 3.4 跨进程/跨任务：资源锁

定时任务与前台会话共享同一个浏览器时，光靠标签隔离不够 —— 可能同时登录同一账号、提交同一表单。

**锁的粒度按资源，不按会话**：

| 锁 | 粒度 | 何时用 |
|---|---|---|
| `tab` | 单标签 | 默认，已由 §3.1 覆盖 |
| `origin` | 同域名 | 用户配置「同一站点同时只允许 1 个会话操作」 |
| `global` | 全浏览器 | 有副作用的批量任务（批量下单、批量删除） |

```ts
interface ResourceLock {
  key: string                    // 'tab:<id>' | 'origin:<host>' | 'global'
  holderSessionId: string
  acquiredAt: number
  ttlMs: number                  // 超时自动释放，防死锁
}
```

**死锁防护**：
- 所有锁都有 TTL（默认 = 脚本超时上限 120s + 30s 缓冲）
- 会话结束时强制释放它持有的所有锁
- 申请锁时若被占，返回**可读的等待信息**给模型，而不是无限阻塞：

```ts
// 模型看到的
{ ok: false, error: 'locked', message: '域名 example.com 正在被「批量导出」任务使用（已 32s），预计还需 40s' }
```

模型据此可以：等待重试 / 换个域名 / 告诉用户。

---

## 4. 定时任务与多窗口

### 4.1 定时任务不能抢占前台会话

**规则**：
- 定时任务**只允许**操作自己创建的标签
- 不得绑定用户当前激活标签
- 前台有会话正在使用某标签时，定时任务申请该标签 → 排队或失败
- 定时任务默认**后台标签**（`setVisible(false)`），避免抢用户视线

> 后台标签的视口是 0×0，交互会失效 —— 这已有降级方案（`docs/codemode-spec.md` §6），
> 定时任务应直接走降级路径（`eval` 驱动），不要依赖真实鼠标事件。

### 4.2 多窗口共享 CDP

现有实现把端口和标签映射写到 `<数据根>/browser-cdp.json`，**单文件多写者**：

```ts
function scheduleCdpState(): void {
  if (cdpStateTimer) return
  cdpStateTimer = setTimeout(() => { /* writeFileSync */ }, 0)
}
```

多窗口/多会话同时触发时，后写的覆盖先写的，可能出现：
- `active.targetId` 指向已被关闭的标签
- 会话读到别的窗口的标签列表

**改法**：
1. 写入用**原子替换**（`writeFileSync(tmp)` + `renameSync`），避免读到半截 JSON
2. `tabs[]` 每项加 `sessionId`，读取方按自己的 session 过滤
3. `active` 改为 `activeByWindow: Record<windowId, targetId>`，不再是全局单值

```jsonc
{
  "port": 51234,
  "session": "chengzi-browser",
  "activeByWindow": { "1": "A0D0...", "2": "541D..." },
  "tabs": [
    { "targetId": "A0D0...", "tabId": "t1", "sessionId": "conv-abc", "ownerWindow": 1, "active": true }
  ]
}
```

### 4.3 会话存储的并发

会话历史（`docs/agent-stack.md` 里的 JSON 文件方案）也要防并发写：

- 一个会话一个文件（`sessions/<sessionId>.json`），天然不冲突
- 全局配置（模型配置、偏好）用**单写者**：主进程是唯一写者，渲染层只读
- 定时任务的历史单独目录，不与会话混写

---

## 5. 中断与并发的交互（容易漏）

### 5.1 中断必须只影响自己

```ts
agent.abort()   // 只能中断本会话
```

**不能**：
- 全局 `kill` 掉 agent-browser 进程（会影响别的会话）
- 关闭共享的 CDP 连接

现有 `abort` 路径：

```
agent.abort() → signal → sandbox.execute({ signal }) → browser() 的 signal → CLI 子进程 kill
```

要保证 `CLI 子进程 kill` 只杀**本会话那次调用拉起的进程**，不能按名字杀。

### 5.2 中断后要释放锁

```ts
try {
  await runScript(...)
} finally {
  lockManager.releaseAll(sessionId)     // 无论成功、失败、中断
  sessionQueue.clear()                  // 清掉排队的命令
}
```

漏了这步 → 会话被中断后锁不释放 → TTL 到期前别的会话全被阻塞。

### 5.3 中断中的标签状态

脚本执行到一半被中断，标签可能停在半完成状态（表单填了一半、提交按钮已点）。

**不做自动回滚**（浏览器状态无法可靠回滚），但要：
- 在会话历史里标记「此脚本被中断，页面状态可能不完整」
- 下次同标签操作前，提示模型先 `snapshot` 确认当前状态

---

## 6. 实现清单

```
src/main/agent/
├── session.ts
│   ├── SessionRegistry          # sessionId → { agent, sandbox, queue, locks, tabId }
│   └── SessionBrowserQueue      # §3.2 串行队列
├── lock/
│   ├── LockManager              # §3.4 资源锁 + TTL + 会话结束释放
│   └── types.ts
└── tool/builtin/
    ├── tools/browser_codemode.ts    # 注入 sessionId、queue、lockManager
    └── lib/browser/
        ├── commands.ts              # 读写命令分类（READONLY_COMMANDS）
        └── tab-binding.ts           # §3.1 一标签一所有者 + --pin-tab

src/main/browser/
├── index.ts                     # evictOldest 改 lastUsedAt + 归属保护（§3.3）
└── cdp.ts                       # 原子写 + activeByWindow（§4.2）

src/main/scheduler/
└── task-runner.ts               # §4.1 定时任务专用标签，不抢前台
```

### 关键不变量（写进代码注释 + 单测）

1. **一个标签在任一时刻最多属于一个会话**
2. **同一会话的写命令严格串行**
3. **淘汰标签时，不淘汰被其他会话持有的**
4. **`--pin-tab` 永远开启**（禁止静默回退到别的标签）
5. **`--session` 由应用注入，模型不能改**（已有，见 codemode-spec §3.6）
6. **中断只影响本会话，且必定释放锁**
7. **绑定失败必须硬失败**，不许自动新建标签顶替

---

## 7. 验收要点（详见 manual-test-cases M6）

| 类别 | 关键断言 |
|---|---|
| 会话隔离 | 两会话并发操作不同页面，结果互不污染；总耗时接近单条（真并行） |
| 绑定冲突 | 第二会话绑定已占用标签 → 明确报错；**不得**静默新建标签并返回成功 |
| 丢失更新 | 同会话并发两条 `open` → 串行执行，两条都真正生效（或第二条明确失败） |
| 标签淘汰 | A 会话在用 tab1，B 新建 8 个标签 → **tab1 不被淘汰**；上限时明确报错 |
| 定时任务 | 后台运行时**不抢占**用户当前标签；不抢焦点 |
| 锁 | 被占时返回可读等待信息；TTL 到期自动释放；中断后立即释放 |
| 中断 | 中断会话 A 不影响会话 B；A 的锁全释放 |
| 状态文件 | 多窗口并发写 `browser-cdp.json` 不产生半截 JSON；`activeByWindow` 各自独立 |

---

## 8. 已知未解决 / 需决策

| 项 | 现状 | 建议 |
|---|---|---|
| **同一标签的"协作"** | 两个会话都想操作同一页时只能排队或接管 | M4 提供用户选择，M5 再考虑细粒度共享（只读共享 + 写独占） |
| **CDP 连接数上限** | 每个 session 一个 CLI 进程，几十个会话时进程数与内存压力未知 | M2 压测；必要时改常驻 daemon 复用 |
| **跨应用实例** | 两个橙子browser 实例用同一 `userData` 会抢 CDP 端口 | 已有 `--remote-debugging-port=0` 随机端口缓解；仍建议单实例锁 |
| **标签上限** | 8 在多会话下偏小 | 提到 16，并按会话配额（每会话最多 4） |
