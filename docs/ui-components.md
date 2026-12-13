# 橙子browser · 前端公共组件复用规范

> 状态：已落地（组件已复制进仓库）
> 来源：`every-code/src/renderer/src/`
> 相关：`docs/composer-spec.md`（输入框）、`docs/tools-spec.md`（权限）、`docs/prototype/chengzi-browser.html`

---

## 0. 三项决策（已确认）

| 项 | 决策 |
|---|---|
| **配色** | **完全采用 every-code 的 `github-dark` / `github-light` 主题**（`--ec-*` 变量）。橙色调只作局部强调 |
| **范围** | **只搬 `components/ui/*` + `icons/*` + 主题 CSS**。业务组件（SettingsDialog、WorkspaceDialog 等）自己写 |
| **引入方式** | **复制进本项目**，独立演进 |

---

## 1. 已复制的文件

```
src/renderer/src/
├── assets/main.css                    # 主题变量 + 全局样式（--ec-* 全套）
├── theme/github.ts                    # 主题定义与解析
├── stores/themeStore.ts               # 主题切换（pinia）
├── lib/fuzzyMatch.ts                  # UiSelect 搜索用的模糊匹配
└── components/
    ├── ui/                            # 15 个基础控件
    │   ├── UiButton.vue
    │   ├── UiSelect.vue               # 含拼音搜索、condensed 收窄
    │   ├── UiDialog.vue
    │   ├── UiMenu.vue
    │   ├── UiPopover.vue
    │   ├── UiField.vue
    │   ├── UiTextarea.vue
    │   ├── UiSwitch.vue
    │   ├── UiAvatar.vue
    │   ├── UiProgress.vue
    │   ├── UiDateRange.vue
    │   ├── MarkdownEditor.vue
    │   ├── OverlayScrollbar.vue
    │   ├── TooltipLayer.vue
    │   ├── FeedbackHost.vue
    │   ├── feedback.ts                # 命令式反馈（toast）
    │   ├── types.ts
    │   └── useAnchoredPop.ts          # 锚定弹层定位
    └── icons/                         # 110 个图标（含 brand/ 9 个模型标）
```

**校验结果**：扫描 133 个文件，所有 `@/` 导入均可解析，**无断链**。

---

## 2. 需要安装的依赖（版本与 every-code 对齐）

```jsonc
{
  "dependencies": {
    "vue": "^3.5.44",
    "pinia": "^4.1.0",
    "@vueuse/core": "^14.4.0",
    "codemirror": "^6.0.2",
    "@codemirror/state": "^6.7.6",
    "@codemirror/view": "^6.43.15",
    "@codemirror/lang-markdown": "^6.3.4",
    "@codemirror/theme-one-dark": "^6.1.3"
  }
}
```

> **版本必须与 every-code 一致**。公共组件里用了 `@vueuse/core` 的 `useResizeObserver` 等 API，
> 跨大版本有破坏性变更。`pinia` 4.x 也是同理（`acceptHMRUpdate` 签名变了）。

---

## 3. 主题：从橙色改为 every-code 的蓝紫

### 3.1 配色映射（原型 → 实现）

原型用的是深底 + 橙色强调，**实现时全部映射到 `--ec-*` 变量**：

| 原型变量 | 原型值 | 实现用 | 说明 |
|---|---|---|---|
| `--bg` | `#07070c` | `--ec-canvas` (`#0a0a10`) | 主背景 |
| `--win` | `#0e0e15` | `--ec-canvas-subtle` (`#15151d`) | 窗口/面板 |
| `--toolbar` | `#1b1b25` | `--ec-field` (`#24242a`) | 工具栏/输入底 |
| `--text` | `#f4f4f7` | `--ec-fg` (`#f4f4f5`) | 主文字 |
| `--muted` | `#9b9baa` | `--ec-fg-muted` (`#a1a1aa`) | 次要文字 |
| `--dim` | `#6c6c7c` | `--text-dim` (`#c4c4ce`) | 弱化文字 |
| **`--accent`** | **`#ff8f3c` 橙** | **`--ec-accent` (`#6d8bff`) 蓝紫** | **主强调色，全局替换** |
| `--teal` | `#2fd0b4` | `--ec-success` (`#3ddc97`) | 成功/允许 |
| `--coral` | `#ff6b5e` | `--ec-danger` (`#ff6b86`) | 危险/拒绝 |
| — | — | `--ec-attention` (`#ffc14d`) | 警示（新增，原型没有） |

### 3.2 橙色怎么保留

橙色（`#ff8f3c`）**不再作主色**，只在两处保留为局部强调：

| 位置 | 理由 |
|---|---|
| 品牌标识（橙子 logo / 应用图标） | 品牌识别 |
| 「AI 正在执行」的脉冲指示 | 与蓝紫的常规强调区分开 |

其余一律用 `--ec-accent`。

### 3.3 双主题必须都支持

every-code 的主题是 `github-dark` / `github-light` 两套。**所有自定义样式必须用变量，不写死颜色**：

```css
/* ✅ 正确 */
.my-block {
  background: var(--ec-canvas-subtle);
  border: 1px solid var(--ec-border);
  color: var(--ec-fg);
}

/* ❌ 错误：浅色主题下会看不清 */
.my-block {
  background: #15151d;
  color: #f4f4f5;
}
```

> 这条是硬要求。`docs/manual-test-cases.md` 的界面契约里有「双主题下无不可读文字」的用例。

---

## 4. 组件使用映射（我们的界面 → 用哪个公共组件）

### 4.1 输入框（`docs/composer-spec.md`）

| 我们的元素 | 用公共组件 | 说明 |
|---|---|---|
| 发送 / 停止按钮 | `UiButton` | `type="primary"` / 停止用 `type="default"` |
| 设置齿轮 | `UiButton` + `SettingsIcon` | `quaternary size="small"` |
| 工作目录胶囊 | `UiButton` + `FolderIcon` | 点击开 `UiSelect` 或系统目录选择器 |
| 技能胶囊 | `UiButton` + `XIcon` | 胶囊形态，`size="tiny"` |
| 斜杠菜单 | `UiMenu` + `useAnchoredPop` | 锚定在光标位置 |
| 权限模式胶囊 | `UiSelect` | `variant="ghost"`，三个选项 |
| 模型选择 | `UiSelect` | `searchable` 开启拼音搜索 |
| 思考强度 | `UiSelect` | 档位动态生成 |
| 上下文大小 | `UiSelect` | 同上 |
| 输入区容器 | `OverlayScrollbar` | 统一滚动条观感 |
| 提示气泡 | `TooltipLayer` | 不自己写 tooltip |
| 操作反馈 | `feedback.ts` | 不自己写 toast |

### 4.2 设置对话框

| 我们的面板 | 用公共组件 |
|---|---|
| 设置容器 | `UiDialog`（`title="设置" width="980px"`） |
| 模型配置面板 | `UiField` + `UiSelect` + `UiTextarea` + `UiButton` |
| 权限规则面板 | `UiField` + `UiTextarea`（规则用文本编辑）+ `UiSwitch` |
| 开关项 | `UiSwitch` |
| 分组标题 | `UiField` |
| 加载/进度 | `UiProgress` |
| 头像（模型/用户） | `UiAvatar` + `brand/*Mark` |

> **模型面板的结构**直接照搬 every-code `views/settings/ModelsPanel.vue` 的布局，
> 但只用公共控件重写，不复制业务组件。

### 4.3 主界面

| 我们的元素 | 用公共组件 |
|---|---|
| 标签条 | `UiButton` + `XIcon` / `PlusIcon` |
| 地址栏 | `UiField` 或原生 input + `UiButton` |
| 侧栏折叠 | `UiButton`（`quaternary`） |
| 会话列表项 | `UiMenu` 或自定义 + `UiAvatar` |
| 设置 / 权限规则面板 | `UiDialog` + `UiSwitch` + `UiTextarea` |
| 危险操作确认（清数据、删空间） | `UiDialog` + `feedback` |
| 图标 | `components/icons/*`（110 个，优先用现成的） |

---

## 5. 图标清单（优先用现成的，不新增）

`components/icons/` 有 110 个单色图标，覆盖常见场景。常用：

| 场景 | 图标 |
|---|---|
| 关闭 / 删除 | `XIcon`、`TrashIcon` |
| 添加 | `PlusIcon` |
| 搜索 | `SearchIcon` |
| 折叠 | `ChevronDownIcon`、`ChevronLeftIcon`、`ChevronRightThinIcon` |
| 勾选 | `CheckMarkIcon` |
| 浏览器 | `BrowserIcon` |
| 文件夹 | `FolderIcon`（若存在，否则用 `FileIcon`） |
| 模型品牌 | `brand/OpenAIMark`、`brand/AnthropicMark`、`brand/QwenMark` 等 9 个 |

> 新增图标前先 `ls components/icons/`，避免重复造。

---

## 6. 改造清单（原型 → 实现）

原型 `docs/prototype/chengzi-browser.html` 是**视觉参考**，配色已过时（橙色）。实现时按 §3.1 映射。

| 原型里的元素 | 实现时 |
|---|---|
| 橙色强调（`#ff8f3c`） | → `--ec-accent`（蓝紫 `#6d8bff`） |
| 手写的 chip / 按钮样式 | → `UiButton` / `UiSelect` |
| 手写的下拉菜单 | → `UiMenu` + `useAnchoredPop` |
| 手写的 toast | → `feedback.ts` |
| 手写的滚动条 | → `OverlayScrollbar` |
| 手写的 tooltip | → `TooltipLayer` |
| 深色单主题 | → 双主题（`github-dark` / `github-light`） |

**原型要不要重做配色？** 暂时不重做 —— 它的作用是表达布局与交互，
配色以 `main.css` 的变量为准。等 M0 骨架跑起来后，用真实组件截图替换。

---

## 7. 不变量

1. **所有按钮、下拉、弹窗、输入框必须用 `components/ui/*`**，不自己写基础控件
2. **所有颜色必须走 `--ec-*` 变量**，不写死十六进制
3. **双主题（dark/light）都要可读**
4. **图标优先复用 `components/icons/`**，新增前先查
5. **不复制 every-code 的业务组件**（SettingsDialog / WorkspaceDialog / SessionListView 等），只复制 `ui/` + `icons/`
6. **依赖版本与 every-code 对齐**，不擅自升级 vue / pinia / vueuse / codemirror
7. **复制过来的组件不修改**；需要定制时在本项目新建包装组件

---

## 8. 同步策略（复制带来的代价）

组件是**复制**进来的，every-code 后续的修复不会自动同步。建议：

| 做法 | 说明 |
|---|---|
| **记录来源** | 本文件 §1 的清单就是来源快照，注明复制日期 |
| **定期 diff** | 需要时对比 `every-code/src/renderer/src/components/ui/`，手工挑修复 |
| **不双向改** | 本项目的定制一律写在包装组件里，不改复制来的文件（否则 diff 失效） |
| **只在必要时同步** | 公共控件已经稳定，优先级低于业务开发 |

---

## 9. 已知取舍

| 项 | 取舍 | 备注 |
|---|---|---|
| 复制而非 submodule | 独立演进，但失去自动同步 | 两个项目本就耦合度低，可接受 |
| 只搬 ui + icons | 业务组件要自己写 | SettingsDialog 等结构差异大，照搬反而要改更多 |
| 配色全面改为蓝紫 | 品牌感弱化（橙子 → 蓝紫） | 用 logo 和「执行中」脉冲保留橙色识别 |
| 原型暂不重做配色 | 原型仍是橙色 | 布局准确，配色以 CSS 变量为准 |
