# 橙子browser · 会话输入框规范

> 状态：设计已定（用户确认三项决策）
> 相关：`docs/ui-components.md`（公共组件与主题）、`docs/tools-spec.md`（工具集与工作目录沙箱）、`docs/agent-stack.md`（Agent 底座）、`docs/concurrency.md`（并发）

---

## 0. 三项决策（已确认）

| 项 | 决策 |
|---|---|
| **作用域** | **全部属于会话**：工作目录、skill、思考强度、上下文大小都是「这个会话」的设置。新会话继承默认值，随时可改 |
| **工作目录** | **按 code mode 方式加上 every-code 的全部工具**，工作目录用来解析相对路径 |
| **富文本** | **CodeMirror 6 + 装饰层**：文档仍是纯文本字符串，skill / 引用 / 路径渲染成不可拆的胶囊 |

> 第三项的理由（every-code 原话）：
> 「不用 contenteditable：那会把选区、IME、撤销、粘贴都变成自研状态机。
> 这里文档仍是普通字符串，技能和代码引用只是 `Decoration.mark`，
> 所以富文本观感和纯文本可靠性可以同时拿到。」

---

## 1. 输入框布局

```
 [📁 ~/projects/my-app ×]  [◫ 当前标签 ×]  [/research ×]   ← 上下文条
┌──────────────────────────────────────────────────────────┐
│  帮我把这个页面的价格抓下来，按        ← CodeMirror 编辑区
│  [/extract ×] 的格式输出                （胶囊不可拆）    │
│                                                          │
│  ＋   允许编辑 ▾   Sonnet 4.5 ▾   12.4K/64K       ◉ 停止  │  ← 工具条
└──────────────────────────────────────────────────────────┘
        ↵ 发送 · ⇧↵ 换行 · 全程本机执行，只连 127.0.0.1
```

**三个区块，从上到下**：

| 区块 | 内容 | 可折叠 |
|---|---|---|
| 上下文条 | 工作目录胶囊 + 当前标签胶囊 + 已选 skill 胶囊 | 有内容才显示 |
| 编辑区 | CodeMirror 6，纯文本 + 装饰；与工具条同在一个圆角框内 | — |
| 工具条 | 附件 `＋` · **一个权限模式胶囊** · 模型胶囊 · token 计数 · 发送 / 停止 | 模型面板点击展开 |
| 提示行 | 快捷键 + 「全程本机」一句话 | — |

> 模型不再单独占一行：模型名收进工具条胶囊，思考强度 / 上下文大小在展开面板里调。

> ⚠️ **模式行只有一个胶囊，不是一排开关。**
> 早前设计在这里放了 7 个「读文件 / 写文件 / 执行命令」开关，**那是错的**：
> 行业内（Claude Code / Cursor / Copilot）都是「权限模式 + 规则表」，
> 不把逐工具开关摆到输入框。**我们不执行时审批**，详见 `docs/tools-spec.md` §5.2。

---

## 2. CodeMirror 6 方案

### 2.1 为什么不用 contenteditable

| 方案 | 选区 | IME（中文输入） | 撤销 | 粘贴 | 结论 |
|---|---|---|---|---|---|
| `contenteditable` | 自研 | **自研，中文输入法组合态极难对** | 自研 | 自研 | ❌ |
| Tiptap / ProseMirror | 框架管 | 框架管 | 框架管 | 框架管 | ⚠️ 文档变 AST，序列化成模型输入要做转换 |
| **CodeMirror 6 + 装饰** | **框架管** | **框架管** | **框架管** | **框架管** | ✅ **文档仍是字符串** |
| 普通 textarea | 浏览器 | 浏览器 | 浏览器 | 浏览器 | ✅ 但没有胶囊 |

选 CodeMirror 6 的关键：**文档模型是纯字符串**，胶囊只是视觉装饰（`Decoration.replace`）。
发给模型时 `view.state.doc.toString()` 直接就是带 `/skillname` 的纯文本，零转换。

### 2.2 胶囊实现

```ts
// 技能胶囊：/name 整体替换成一个 WidgetType，光标进不去，只能整体删除
class SkillChipWidget extends WidgetType {
  constructor(readonly name: string) { super() }
  eq(other: SkillChipWidget) { return other.name === this.name }
  toDOM() {
    const el = document.createElement('span')
    el.className = 'cm-skill-chip'
    el.textContent = `/${this.name}`
    el.dataset.skill = this.name
    return el
  }
  ignoreEvent() { return false }   // 允许点 × 删除
}

// 用 ViewPlugin 扫描文档，给每个 /skillname 加装饰
const skillChipPlugin = ViewPlugin.fromClass(class {
  decorations: DecorationSet
  constructor(view: EditorView) { this.decorations = buildChips(view) }
  update(u: ViewUpdate) {
    if (u.docChanged || u.viewportChanged) this.decorations = buildChips(u.view)
  }
}, { decorations: (v) => v.decorations })
```

**胶囊是「整体替换」而不是「加样式」**：`Decoration.replace` 让胶囊内部不可编辑，
避免用户把 `/research` 改成 `/researc` 这种半截状态。

### 2.3 斜杠菜单（复用 every-code 的纯逻辑）

`findSlashToken` 的规则（原样照搬，已考虑 URL / 路径误触发）：

```ts
/**
 * 从光标向前找最近的「/」。token 必须顶格或跟在空白后，
 * 且「/」到光标之间不含空白；否则视为普通文本（路径、网址等）。
 */
export function findSlashToken(text: string, caret: number): SlashToken | null {
  if (caret < 1 || caret > text.length) return null
  for (let i = caret - 1; i >= 0; i--) {
    const ch = text[i]
    if (ch === '/') {
      if (i > 0 && !/\s/.test(text[i - 1])) return null   // ← 关键：a/b 不算
      return { start: i, query: text.slice(i + 1, caret) }
    }
    if (/\s/.test(ch)) return null
  }
  return null
}
```

> 这条规则很重要：`https://example.com` 和 `~/projects/app` 里的 `/` **不会**弹菜单。

**菜单混排**：技能 + 快捷功能（本产品只有技能，没有 git/editor/processes 那类页面跳转）。

### 2.4 关键交互

| 操作 | 行为 |
|---|---|
| 输入 `/` | 弹菜单，列出全部技能 |
| 继续输入 | 按名称/描述过滤；名称命中的排前 |
| ↑ ↓ | 移动高亮 |
| Enter / Tab | 选中，插入 `/name `，光标落空格后 |
| Esc | 关菜单，`/` 保留为普通文本 |
| 点胶囊上的 × | 删除整个胶囊（含尾随空格） |
| 粘贴多行文本 | 保留换行，不转成胶囊 |
| Enter | 空闲时发送，运行中或队列暂停时加入队尾 |
| ⌘Enter / Ctrl+Enter | 运行中将纯文字作为插话，其余时间与 Enter 相同 |
| Shift+Enter | 换行，输入法组合中的 Enter 不触发发送 |

**IME 保护**：`compositionstart` / `compositionend` 期间不处理斜杠菜单与快捷键，
否则中文输入法打「/」时会被误触发。

### 2.5 排队与插话

每个对话维护独立的内存队列。排队时保留图片、技能、工作目录和目标标签，发送时再从已完成的问答构造历史。队列中的消息可以移除，纯文字还可以转成插话。停止或出错时暂停，用户点击「继续发送」后恢复。

插话进入当前主任务的下一次模型调用，保留工具执行结果。模型接收后，插话显示在对应回复的位置并随会话保存。若普通任务已结束，未送达的插话优先于其他排队消息发送。区块编辑任务错过插话时暂停队列，避免脱离原选区自动执行。

---

## 3. 工作目录

### 3.1 会话级绑定

```ts
interface SessionSettings {
  sessionId: string
  workspaceRoot: string | null    // 绝对路径；null = 使用默认会话目录
  skills: string[]                // 已启用技能名
  model: {
    providerId: string
    modelId: string
    thinkingLevel: ThinkingLevel  // off | minimal | low | medium | high
    contextWindow: number         // 本次会话请求的上下文窗口（字节数/token 数）
  }
}
```

每次打开 AI 侧栏默认进入聊天。优先恢复上次查看的对话，记录不存在时回到最近更新的普通对话。独立的定时任务结果不参与自动选择，未发送的草稿和用户指定的操作目标优先保留。

工作目录随对话保存。新建对话和重启自动恢复时，沿用最后一次选择的有效目录。手动切换历史对话时使用该会话的目录。选择「默认目录」会清除默认选择，保留最近目录列表。

未手动选择时，工作目录默认是：

```
<应用数据目录>/downloads/<yyyy-mm-dd>/<会话id>
```

下载的文件、转码产物、脚本写的文件都落在这里，模型直接用相对路径就能互相引用。
界面上的胶囊显示「默认目录」，悬停给出完整路径。

### 3.2 切换时机与限制

| 时机 | 允许 | 说明 |
|---|---|---|
| 会话开始前 | ✅ | 从最近目录 / 选择器选 |
| 已有对话，当前空闲 | ✅ | 选中或移除目录后直接生效，无需确认。后续请求使用新目录，历史回复仍按当轮保存的目录定位文件 |
| 当前请求运行中 | ❌ 禁止 | 等待完成或先停止当前请求 |

### 3.3 目录选择器

- 用 Electron `dialog.showOpenDialog({ properties: ['openDirectory'] })`
- 记住最近 5 个目录（全局，跨会话）
- 支持拖拽文件夹到输入框
- 显示时用 `~` 缩写（`~/projects/my-app`），悬停显示绝对路径
- 菜单提供「默认目录」条目，随时切回会话默认目录；当前使用的目录高亮
- 菜单提供「打开本地文件夹」，用系统文件管理器打开当前工作目录（未选目录时打开该会话的默认目录，目录在首次使用时创建）

### 3.4 文件路径

工作目录用于解析相对路径。文件与媒体工具也接受其他目录的本地绝对路径。系统关键目录、应用私有数据和敏感文件受保护，详见 `docs/tools-spec.md`。

---

## 4. 思考强度与上下文大小

### 4.1 实测：两者都能在运行时切换

```ts
// thinkingLevel 是 AgentState 的可写字段
agent.state.thinkingLevel = 'high'          // ✅ 立即生效（影响后续请求）

// contextWindow 在 model 对象上
agent.state.model = { ...agent.state.model, contextWindow: 32000 }   // ✅
```

实测输出：

```
初始 thinkingLevel: off
模型 supported: ["off","minimal","low","medium","high"]
切换后: high
改后 contextWindow: 32000
```

### 4.2 思考强度的取值

pi-ai 的 `getSupportedThinkingLevels(model)`：

```ts
function getSupportedThinkingLevels(model) {
  if (!model.reasoning) return ["off"]           // ← 不支持思考的模型只有 off
  return EXTENDED_THINKING_LEVELS.filter((level) => {
    const mapped = model.thinkingLevelMap?.[level]
    if (mapped === null) return false            // ← 显式禁用
    if (level === "xhigh" || level === "max") return mapped !== undefined  // ← 需显式声明
    return true
  })
}
```

**实测取值**：

| 模型情况 | 可选值 |
|---|---|
| `reasoning: false` | `off` |
| `reasoning: true`（默认） | `off` / `minimal` / `low` / `medium` / `high` |
| 显式声明 `thinkingLevelMap` | 额外可有 `xhigh` / `max` |

**UI 规则**：
- 下拉选项**必须由 `getSupportedThinkingLevels()` 动态生成**，不写死
- 模型不支持思考时，选项只有一个 `off`，控件置灰并提示「此模型不支持思考」
- 用户选的级别若新模型不支持，用 `clampThinkingLevel(model, level)` 就近降级，**并提示已调整**

```ts
const next = clampThinkingLevel(newModel, wanted)
if (next !== wanted) toast(`「${wanted}」不被该模型支持，已调整为「${next}」`)
```

### 4.3 上下文大小

**含义要写清楚，避免误解**：这是**请求时声明的上下文窗口**，不是「保留多少条消息」。

```ts
interface ContextOption {
  label: string
  tokens: number
  note: string
}
// 按模型 contextWindow 生成档位
const options = buildContextOptions(model.contextWindow)
// 例：model.contextWindow = 200000 →
//   8K / 16K / 32K / 64K / 128K / 200K(最大)
```

**规则**：
1. 档位上限 = `model.contextWindow`，超过不允许
2. 默认值 = `min(model.contextWindow, 32000)`（本地小模型友好）
3. 改动**只影响后续请求**；已发生的对话不裁剪
4. 超出实际窗口时，`pi-ai` 的溢出处理会介入（`utils/overflow.js`），但我们**必须提前拦住**，不依赖它
5. 与压缩策略的关系见 §4.4

### 4.4 上下文用完时怎么办

| 策略 | 行为 | 何时用 |
|---|---|---|
| **截断**（默认） | 保留 system + 最近 N 轮，丢弃中间 | 简单、可预测 |
| 摘要压缩 | 用模型把旧对话压成摘要 | 长会话，但要多一次请求 |
| 报错 | 直接提示用户开新会话 | 最保守 |

**M3 只做截断**，摘要压缩留到 M5。截断规则：

```ts
function trimToContext(messages: AgentMessage[], limitTokens: number): AgentMessage[] {
  // 1. system 消息永远保留
  // 2. 从最新往前累加，超限就停
  // 3. 保证不切断 toolCall / toolResult 配对（切断会 400）
  // 4. 被丢弃的部分在 UI 上明确标注「已省略 N 条历史」
}
```

> **第 3 条是坑**：OpenAI / Anthropic 都要求 `toolCall` 与 `toolResult` 成对出现。
> 从中间截断会把配对拆开，请求直接 400。必须按「消息组」截断，不能按条。

---

## 5. Skill

### 5.1 结构（沿用 every-code 的约定）

```
<skill-folder>/
├── SKILL.md          # 必需，frontmatter 有 name / description
└── scripts/
    └── run.js        # 可选，可被调用
```

`SKILL.md` frontmatter：

```markdown
---
name: research
description: 在多个搜索结果页里提取要点并汇总
---

正文：告诉模型这个技能怎么用、有哪些脚本可调。
```

### 5.2 注入方式

**不是把 SKILL.md 全文塞进 system prompt**（会爆上下文）。两级：

| 级别 | 内容 | 何时进上下文 |
|---|---|---|
| 索引 | `name` + `description`（一行） | **总是**，占几十 token |
| 正文 | SKILL.md 全文 | 用户 `/skillname` 选中后，作为一条 system 消息追加 |

```ts
// 用户输入 /research 时
agent.state.messages.push({
  role: 'system',
  content: `## 技能：research\n\n${skillBody}`
})
```

### 5.3 脚本执行

技能可带脚本，执行时：

- **cwd = 技能目录**（不是工作目录）——脚本可能依赖同目录的资源
- PATH 用**用户终端那份**（打包后从 Dock 启动只有 `/usr/bin:/bin`，会找不到 Homebrew/nvm 的 node）
- 找不到 node 时退回 Electron 自带运行时（`process.execPath` + `ELECTRON_RUN_AS_NODE=1`）
- 超时 120s，输出上限 64KB
- **路径必须落在技能目录内**（防 `../` 逃逸）

> 这几条全部来自 every-code `skill/host.ts` 的踩坑，原样照搬。

### 5.4 技能的来源

本期：**用户本机目录**（`~/.chengzi-browser/skills/` + `~/.claude/skills/` + 用户自定义路径）。
不做远程下发（纯本地产品），不做 `builtin:` 前缀。Claude 技能目录按 `CLAUDE_CONFIG_DIR` 解析，
软链进来的技能目录按真实路径读取；同名技能以应用自己的目录优先。

---

## 6. 状态流转

### 6.1 会话创建

```
新会话
  ├─ workspaceRoot ← 最后选中的有效目录（已移除或失效时为 null）
  ├─ skills ← []（空，用户按需 / 选）
  └─ model ← 全局默认模型 + thinkingLevel: 'off' + contextWindow: 默认档
```

### 6.2 会话中途修改

| 改动 | 生效范围 | 需要重建 Agent？ |
|---|---|---|
| `thinkingLevel` | 后续请求 | ❌ 直接赋值 `agent.state.thinkingLevel` |
| `contextWindow` | 后续请求 | ❌ 直接赋值 `agent.state.model` |
| 换模型 | 后续请求 | ❌ 赋值 `agent.state.model` |
| `skills` 增删 | 后续请求 | ❌ 追加 system 消息 |
| `workspaceRoot` | 后续工具调用 | ❌ 工具从会话设置读，**不需要重建** |

**五个都不需要重建 Agent** —— 这是 pi-agent 把配置放在 `state` 上带来的好处。
但**正在跑的脚本不受影响**（它已经拿着旧参数了），UI 要提示「下一轮生效」。

### 6.3 持久化

会话文件里存全量：

```jsonc
// ~/.chengzi-browser/sessions/<sessionId>.json
{
  "id": "conv-abc",
  "title": "查本地大模型推荐",
  "settings": {
    "workspaceRoot": "/Users/example/projects/my-app",
    "skills": ["research", "extract"],
    "model": {
      "providerId": "ollama",
      "modelId": "qwen2.5:7b",
      "thinkingLevel": "medium",
      "contextWindow": 32000
    }
  },
  "messages": [ /* ... */ ],
  "createdAt": 1734567890,
  "updatedAt": 1734567999
}
```

**一个会话一个文件**，与并发方案一致（`docs/concurrency.md` §4.3）：天然不冲突。

---

## 7. 实现清单

```
src/renderer/src/components/composer/
├── ChatComposer.vue           # 容器：上下文条 + 编辑区 + 模式行 + 模型条
├── EditorCm.vue               # CodeMirror 6 封装
├── chips/
│   ├── skillChip.ts           # SkillChipWidget + 装饰插件
│   └── pathChip.ts            # 工作目录胶囊
├── SkillSlashMenu.vue         # 斜杠菜单（用 UiMenu + useAnchoredPop）
├── PermissionModeBadge.vue    # 权限模式（用 UiSelect variant="ghost"）
├── ModelPicker.vue            # 模型胶囊 + 展开面板
│   ├── ThinkingPicker.vue     # 思考强度（UiSelect，档位动态）
│   └── ContextPicker.vue      # 上下文大小（UiSelect，按模型窗口生成）
└── lib/
    ├── skillSlash.ts          # findSlashToken / filterSkills / applySkillPick（纯逻辑，可单测）
    └── contextOptions.ts      # buildContextOptions / clamp 提示

src/renderer/src/stores/
└── sessionSettingsStore.ts    # 会话级设置（工作目录/skill/模型/思考/上下文）

src/renderer/src/views/settings/
└── PermissionsPanel.vue       # 规则表编辑（UiDialog + UiField + UiTextarea）

src/main/
├── session/
│   └── settings.ts            # 会话设置读写 + 校验
└── ipc/
    └── workspace.ts           # dialog.showOpenDialog + 最近目录
```

### 基础控件一律用公共组件（详见 `docs/ui-components.md`）

**不自己写按钮、下拉、弹窗、输入框、toast、tooltip、滚动条**：

| 我们的元素 | 用公共组件 |
|---|---|
| 发送 / 停止 / 齿轮 | `UiButton` |
| 权限模式 / 模型 / 思考 / 上下文 | `UiSelect` |
| 斜杠菜单 | `UiMenu` + `useAnchoredPop` |
| 设置弹窗 | `UiDialog` |
| 工作目录 / 技能胶囊 | `UiButton` + `XIcon` |
| 输入区滚动 | `OverlayScrollbar` |
| 提示气泡 | `TooltipLayer` |
| 操作反馈 | `feedback.ts`（不自己写 toast） |
| 图标 | `components/icons/*`（110 个） |

> 配色全部走 `--ec-*` 变量，双主题（github-dark / github-light）都必须可读。

### 不变量

1. **胶囊只存在于编辑器视觉层**，发给模型的永远是纯文本
2. **思考强度档位必须由 `getSupportedThinkingLevels()` 生成**，不写死
3. **上下文档位上限 = `model.contextWindow`**，不允许超过
4. **截断按消息组，不按条**（保 `toolCall`/`toolResult` 配对）
5. **切工作目录不重建 Agent**，且只在下一次请求生效（空闲时直接切换，运行中禁止）
6. **技能索引常驻、正文按需注入**，不把全文塞进 system prompt
7. **IME 组合期间不处理斜杠菜单与快捷键**
8. **权限在输入框只有一个模式胶囊**，不放逐工具开关（详见 tools-spec §5.2）
9. **所有基础控件用 `components/ui/*`**，颜色走 `--ec-*` 变量

---

## 8. 已知取舍

| 项 | 取舍 | 备注 |
|---|---|---|
| 富文本只到胶囊 | 不做加粗/斜体/列表 | 模型不需要；做 Markdown 编辑器收益低于成本 |
| 工作目录与路径保护 | 允许用绝对路径操作普通文件 | 详见 tools-spec |
| 上下文只做截断 | 不做摘要压缩 | M5 再评估 |
| 技能不做远程下发 | 纯本地 | 与产品定位一致 |
| 会话中途改设置 | 下一轮生效 | 正在跑的脚本不受影响，UI 要提示 |
| **权限不进输入框** | 只一个模式胶囊 | 规则表在设置页；逐工具开关是反例（见 tools-spec §5.2.7） |
| **配色改用 every-code 主题** | 橙色降为局部强调 | 基础控件自带主题，不改它们才能复用（见 ui-components §3） |
