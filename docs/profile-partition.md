# 橙子browser · 账号空间（Profile / Partition）规范

> 状态：设计定稿，待实现
> 解决两件事：
> 1. **同一网站多个账号同时登录**（如两个 Gmail、两个小红书、两个后台）
> 2. **关闭再打开，登录状态保持**
>
> 相关：`docs/concurrency.md`（并发隔离）、`docs/manual-test-cases.md`（M8 用例）

---

## 0. 一句话方案

**用 Electron 的 `persist:` 分区做「账号空间」，每个空间一套独立 cookie / localStorage / IndexedDB。**

```ts
new WebContentsView({
  webPreferences: { partition: `persist:profile-${profileId}` }
})
```

`persist:` 前缀 = 落盘持久化；不同 `profileId` = 完全隔离的存储。

---

## 1. 先纠正一个错误认知

`docs/concurrency.md` §2.1 原写「每个 session 有自己的标签绑定、**cookie 域**」——**这是错的**。

`agent-browser --session a` 只是给**外部 CLI** 一个操作句柄，用于标签绑定与命令归属。
它**不创建 cookie 容器**。实测：

```bash
agent-browser --cdp 19334 --session a open https://example.com   # 登录 A 账号
agent-browser --cdp 19334 --session b open https://example.com   # 看到的是 A 的登录态！
```

因为 every-code 里所有标签共用同一个分区：

```ts
const BROWSER_PARTITION = 'persist:everycode-browser'   // ← 全局唯一
```

**结论**：session（Agent 会话）与 profile（账号空间）是**两个正交的概念**：

| 概念 | 作用 | 隔离什么 |
|---|---|---|
| **session**（Agent 会话） | 一个对话 = 一个操作域 | 标签绑定、`@ref` 编号、命令归属 |
| **profile**（账号空间） | 一套登录身份 | cookie、localStorage、IndexedDB、缓存、UA |

同一个 profile 可以被多个 session 用；同一个 session 也可以切 profile。

---

## 2. 数据模型

```ts
interface BrowserProfile {
  id: string            // 'p_ab12cd'，创建后不变
  name: string          // 显示名，如「工作号」「个人号」，可改
  color: string         // 标签条角标色，用于视觉区分
  emoji?: string        // 可选图标
  createdAt: number
  lastUsedAt: number
  /** 隐私空间：关闭窗口即销毁（内存分区，无 persist: 前缀） */
  ephemeral: boolean
}
```

存储：`<数据根>/profiles.json`

```jsonc
{
  "version": 1,
  "profiles": [
    { "id": "p_default", "name": "默认", "color": "#6d8bff", "createdAt": 0, "lastUsedAt": 0, "ephemeral": false },
    { "id": "p_work01",  "name": "工作号", "color": "#3ddc97", "createdAt": 1734567890, "lastUsedAt": 1734567999, "ephemeral": false }
  ],
  "lastProfileId": "p_work01"
}
```

> **必须有一个不可删除的 `p_default`**，避免「一个空间都没有」的状态。

---

## 3. 分区命名规则

```
persist:czprofile-<profileId>     普通空间（落盘）
czprofile-<profileId>-eph        隐私空间（内存，不加 persist:）
```

**规则**：

1. 前缀固定 `czprofile-`，与 every-code 的 `everycode-browser` 区分开
2. `profileId` 只允许 `[a-z0-9_]`，**禁止路径分隔符**（分区名会变成磁盘目录名）
3. 分区名**一旦创建不可改**（改了就等于换了个空间，登录态丢失）
4. 改名只改 `name` 字段，不动分区

磁盘落点：

```
<userData>/Partitions/czprofile-p_work01/
├── Cookies
├── Local Storage/
├── IndexedDB/
├── Session Storage/
└── ...
```

---

## 4. 登录态保持（需求 2）

### 4.1 为什么 `persist:` 就够了

Chromium 的 cookie / localStorage 默认**立即或异步落盘**，`persist:` 分区指向真实目录，
所以正常退出后重启仍在。

但有三个坑必须处理：

| 坑 | 现象 | 处理 |
|---|---|---|
| **DOMStorage 延迟写盘** | 刚登录就退出，`localStorage` 里的 token 没落盘 | 退出前调 `ses.flushStorageData()` |
| **Cookie 加密密钥** | macOS 用 Keychain 加密 cookie，换了签名证书会解不开 | 打包必须固定签名；开发/生产分区隔离 |
| **异常退出** | 强杀进程，写到一半 | 分区目录要能自愈；损坏时提示「重新登录」而非崩溃 |

### 4.2 退出时刷盘

```ts
app.on('before-quit', async (e) => {
  if (flushing) return
  e.preventDefault()
  flushing = true
  try {
    // 所有已用过的分区都要刷
    for (const profileId of usedProfileIds) {
      const ses = session.fromPartition(partitionOf(profileId))
      await ses.flushStorageData()      // DOMStorage → 磁盘
      await ses.cookies.flushStore()    // cookie → 磁盘
    }
  } finally {
    app.quit()
  }
})
```

> **`cookies.flushStore()` 不能漏**。只刷 `flushStorageData` 不管 cookie，
> 会出现「localStorage 里还在但 cookie 没了」的半登录态。

### 4.3 崩溃恢复

```ts
// 启动时给每个 profile 写一个健康标记
const marker = path.join(profileDir, '.czprofile-ok')

// 正常退出：写 marker
// 启动时：marker 不存在 → 上次异常退出
//   → 不删数据（cookie 可能还在），但 UI 提示「上次异常退出，如登录失效请重新登录」
```

**不要**在检测到异常退出时清空分区——大多数情况下登录态是好的，清了反而让用户重登。

### 4.4 什么情况下登录态会真的丢

| 情况 | 是否丢 | 说明 |
|---|---|---|
| 正常关闭 → 重开 | ❌ 不丢 | 需求 2 的核心场景 |
| 强杀进程 → 重开 | ⚠️ 可能丢最近几秒的写入 | 已登录的旧 cookie 仍在 |
| 换签名证书 | ✅ 丢（macOS） | Keychain 密钥变了；用固定证书避免 |
| 用户手动「清除数据」 | ✅ 丢 | 预期行为 |
| 隐私空间关闭窗口 | ✅ 丢 | 预期行为（内存分区） |
| 换 profile | ❌ 不丢 | 各空间独立 |
| 升级应用版本 | ❌ 不丢 | 分区目录不动 |

---

## 5. 多账号同时登录（需求 1）

### 5.1 用户看到的样子

标签条上每个标签带一个**空间角标**（颜色点 + 首字母）：

```
┌──────────────────────────────────────────────────────────┐
│ ●工 mail.google.com  │ ●个 mail.google.com  │ ＋        │
└──────────────────────────────────────────────────────────┘
  ↑ 工作号                  ↑ 个人号
```

两个标签指向同一个 URL，但**各自独立的登录态**。

### 5.2 三种打开方式

| 场景 | 交互 |
|---|---|
| **新建标签时选空间** | 点 `＋` 长按 / 右键 → 显示空间列表；或先切当前空间再 `＋` |
| **把已有标签换空间** | 标签右键 → 「在另一空间打开」（原标签保留） |
| **全局切换当前空间** | 标签条右侧的空间胶囊，切了之后新标签默认用它 |

### 5.3 空间管理面板

设置 → 账号空间，或点空间胶囊 → 「管理空间」：

```
┌─────────────────────────────────────────────┐
│ 账号空间                                     │
│                                             │
│ ● 默认       2 个标签   [改名] [清数据]      │
│ ● 工作号     1 个标签   [改名] [清数据]      │
│ ● 个人号     0 个标签   [改名] [清数据]      │
│                                             │
│ [＋ 新建空间]  [＋ 新建隐私空间]              │
└─────────────────────────────────────────────┘
```

操作说明：

| 操作 | 行为 |
|---|---|
| 改名 | 只改 `name`，分区不变，**登录态保留** |
| 换色 | 只改 `color` |
| 清数据 | 二次确认 → `ses.clearStorageData()` + `ses.clearCache()` → 该空间所有标签需重新登录 |
| 删除空间 | 需先关闭该空间所有标签；删除后分区目录一并删除（不可恢复，二次确认） |
| 新建隐私空间 | `ephemeral: true`，无 `persist:`，关窗口即清 |

---

## 6. 与并发方案的关系

### 6.1 隔离矩阵

| 维度 | 隔离单位 | 说明 |
|---|---|---|
| 标签绑定 / `@ref` | **session**（Agent 会话） | 已有方案，不变 |
| cookie / 登录态 | **profile**（账号空间） | 本文新增 |
| 磁盘写入 | 会话文件按 session 分文件 | 已有方案，不变 |

**两者正交**：两个 session 用同一个 profile → 看到同一份登录态；
一个 session 切到另一个 profile → 看到另一份。

### 6.2 定时任务用哪个空间

定时任务必须显式指定 profile：

```jsonc
{
  "id": "job_1",
  "name": "每天抓取后台数据",
  "profileId": "p_work01",     // ← 必填，不给默认值
  "sessionMode": "ephemeral",   // 每次跑新建临时 Agent 会话
  "cron": "0 9 * * *"
}
```

**不给默认值**：定时任务静默用「默认空间」可能读到错的账号，比报错更糟。

### 6.3 CDP 与外部工具

`browser-cdp.json` 需要补充 profile 信息，否则外部 agent-browser 不知道哪个标签属于哪个空间：

```jsonc
{
  "port": 60692,
  "targets": [
    { "targetId": "ABC", "title": "...", "url": "...", "profileId": "p_work01" }
  ]
}
```

> 外部工具跨 profile 操作时，只能通过 `Target.attachToTarget` 到具体 `targetId`，
> **不存在「切 profile」的 CDP 命令**——profile 是应用层概念。

---

## 7. 实现清单

```
src/main/browser/
├── profile/
│   ├── store.ts            # profiles.json 读写（原子写 + 校验）
│   ├── partition.ts        # partitionOf(profileId) / 合法性校验
│   ├── lifecycle.ts        # 创建 / 删除 / 清数据 / 刷盘
│   └── guard.ts            # 分区名合法性、删除前检查占用
├── index.ts                # createTab 时按 profileId 取 partition
└── cdp.ts                  # browser-cdp.json 补 profileId

src/main/
└── app/
    └── quit.ts             # before-quit 刷盘（flushStorageData + cookies.flushStore）

src/renderer/src/
├── components/browser/
│   ├── ProfileBadge.vue        # 标签上的空间角标（UiAvatar 复用）
│   └── ProfileSwitcher.vue     # 空间胶囊 + 下拉（UiSelect）
└── views/settings/
    └── ProfilesPanel.vue       # 空间管理（UiDialog + UiButton + UiField）
```

### 不变量

1. **`p_default` 永远存在且不可删除**
2. **分区名创建后不可变**，改名只改显示名
3. **分区名禁止路径分隔符**，只允许 `[a-z0-9_]`
4. **退出前必须 `flushStorageData()` + `cookies.flushStore()`**，缺一不可
5. **隐私空间不加 `persist:` 前缀**，且不写入 `profiles.json` 的持久列表（只在内存）
6. **定时任务必须显式指定 `profileId`**，不回落默认
7. **删除空间前必须关闭其所有标签**
8. **检测到异常退出不自动清数据**，只提示
9. **清数据必须二次确认**，且提示「该空间所有网站需要重新登录」

---

## 8. 已知取舍

| 项 | 取舍 | 备注 |
|---|---|---|
| 用 partition 而非独立窗口进程 | 同一进程内多分区，内存占用更低 | 真要强隔离（防指纹关联）需要独立 `app` 实例，本期不做 |
| 空间数量不设硬上限 | 每个分区约 10-50MB | 超过 10 个时 UI 提示占用，不阻止 |
| 不支持导入/导出 cookie | 纯本地产品，避免凭据外流 | 用户要迁移就手动登录 |
| 不做指纹隔离 | 各空间 UA/时区相同 | 多账号是同一个人，不需要反关联 |
| 隐私空间关窗即清 | 符合预期 | 想保留就用普通空间 |
| **定时任务必须显式指定空间** | 多一步配置 | 避免静默读错账号 |
