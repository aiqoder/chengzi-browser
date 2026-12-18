# 开发与发版

面向贡献者的工程说明。用户使用文档见根目录 [README](../README.md)。

## 环境与运行

使用 Node.js 22.19+ 和 npm。开发环境和打包环境共用默认的数据目录，不能同时打开同一目录下的两个实例。

```sh
npm ci
npm run dev
```

```sh
npm run build   # 类型检查并构建
npm start       # 启动构建结果
npm run pack    # 为当前平台生成 release 下的应用目录
npm run dist    # 为当前平台生成安装包，不发布
node --experimental-strip-types --test tests/agent.test.ts   # 离线 Agent 回归
node --experimental-strip-types --test tests/media.test.ts   # 媒体参数构建（纯函数）
node scripts/verify-media.mjs                                # 媒体能力端到端验收
```

macOS Apple Silicon 的本机包为 `release/mac-arm64/橙子浏览器.app`。图标源文件为 `src/renderer/src/assets/orange.svg`，打包使用根目录导出的 1024 × 1024 `icon.png`。

## 内置 ffmpeg

安装包带 `ffmpeg` 与 `ffprobe`，由 `scripts/fetch-media.mjs` 从 `ffmpeg-static` 的 b6.1.1 发布资产下载，**不进 git**。

```sh
npm run media:fetch              # 当前平台
npm run media:fetch -- --all     # 发版前准备四个平台
npm run media:fetch -- --force   # 重新下载
```

- 落盘位置：`resources/media/<平台>-<架构>/`，例如 `resources/media/darwin-arm64/ffmpeg`。
- `resources/media/manifest.json` 记录每个文件的大小与 SHA-256，下载会先校验，避免把半截文件打进安装包。
- 打包时 `extraResources` 把它拷到 `…/Contents/Resources/media/<平台>-<架构>/`，运行时按 `process.resourcesPath` 查找；开发模式回退到仓库里的 `resources/media`。
- 直接连 GitHub 常被中断，脚本会在 90 秒超时后依次改用 `ghfast.top`、`gh-proxy.com` 镜像。
- 单个 ffmpeg 约 45–80 MB，安装包因此明显变大，这是内置的代价。不装媒体能力时删掉 `package.json` 里对应的 `extraResources` 条目即可；该条目要求目录存在，缺目录时 electron-builder 会直接失败。

运行时的查找顺序与调试变量：

| 变量 | 作用 |
| --- | --- |
| `CHENGZI_FFMPEG` | 指定 ffmpeg 绝对路径（开发调试用），优先于内置二进制 |
| `CHENGZI_FFPROBE` | 同上，指定 ffprobe |

媒体命令的参数构建在 `src/main/ffmpeg-args.ts`（纯函数、可单测），路径沙箱与子进程执行在 `src/main/ffmpeg.ts`。新增命令时两处都要改：参数白名单在 `buildArgs`，限域与清理在 `Media.run`。

## 环境变量

| 变量 | 作用 |
| --- | --- |
| `CHENGZI_HOME` | 数据目录，默认 `~/.chengzi-browser` |
| `CHENGZI_MAX_TABS` | 最多保留的打开标签数，默认 16，超限时移除最久未用且未被任务占用的标签 |
| `CHENGZI_FFMPEG` / `CHENGZI_FFPROBE` | 覆盖内置媒体二进制路径 |
| `CHENGZI_GITHUB_PROXY` | 更新下载代理前缀，设为 `off` 时仅直连 GitHub |

## 安装包的签名状态

当前仅做临时签名，没有 Apple 开发者证书和公证，不能静默替换。macOS 更新时需要退出应用、打开 DMG、把应用拖到「应用程序」并选择「替换」；系统拦截时先核对下载来源与 `SHA256SUMS`，再到「系统设置 → 隐私与安全性」选择「仍要打开」。不要关闭系统安全检查。

## 自动更新

- 安装版启动约 12 秒后、此后每 6 小时检查正式版，自动下载并校验，安装前提示确认。也可从「设置 → 关于橙子浏览器 → 检查更新」手动触发。Windows 启动安装器，Linux 尝试在原位置替换可写的 AppImage 并重启，macOS 提示手动替换。开发模式不发起更新请求。
- 更新文件优先放在 `~/.chengzi-browser/updates/`（设置 `CHENGZI_HOME` 时跟随数据目录），不可写时使用系统临时目录。保留已校验的安装包，重复下载前会检查缓存。
- 默认先请求 GitHub Releases 的更新清单，600 毫秒后加入 `https://ghfast.top/`、1200 毫秒后加入 `https://gh-proxy.com/` 竞速。优先使用最快通过签名校验的线路静默下载，失败时换源，整包校验通过后才提示安装。第三方代理可能看到 IP 和公开资源路径，服务可用性不保证。启动前可设置 `CHENGZI_GITHUB_PROXY=https://你的代理域名/` 优先用指定的 HTTPS 前缀代理、失败后直连，或设为 `off` 仅直连。代理须支持 `https://代理域名/https://github.com/…`。
- 客户端用内置公钥验证 `update.json` 的 Ed25519 签名，再核对文件名、大小和 SHA-256；校验失败不安装。

## 发布正式版

将已验证的提交推到 GitHub 后，创建并推送新的 `v主版本.次版本.修订号` 标签：

```sh
git tag v0.1.1
git push origin v0.1.1
```

[Release 工作流](../.github/workflows/release.yml) 仅在构建目录中用标签覆盖应用版本，不回写分支。macOS arm64/x64 在同一台 `macos-15` runner 上顺序打包（减少同时抢两个 macOS runner 导致排队失败），Windows 与 Linux 并行。四个安装包全部构建完成后，独立发布任务生成 `SHA256SUMS` 和签名清单，验证通过才创建 Release。请按版本递增发版，勿复用已发布的标签。

更新签名与 Apple 签名相互独立。仓库 Actions Secret `UPDATE_SIGNING_KEY` 必须是与 `src/main/release.ts` 公钥配套的 Ed25519 PKCS#8 PEM 私钥。不要将私钥放入源码或安装包。自行部署时需更换仓库地址和密钥对；替换原密钥前须考虑旧客户端的公钥迁移，否则需用户手动安装新版本。

## 内部地址

地址栏可直接输入这些地址，只在应用界面内处理，不作为网站加载：

`chengzi://newtab`、`chengzi://bookmarks`、`chengzi://history`、`chengzi://downloads`、`chengzi://settings`（含 `/appearance`、`/search`、`/tabs`、`/model`）、`chengzi://about`、`chengzi://design`。

这些页面的地址就是上面这些 `chengzi://` 开头的形式，由应用界面渲染，不是网页。Agent 侧用 `panel("downloads|history|bookmarks|settings")` 打开对应界面（例如 `panel("downloads")` 打开 `chengzi://downloads`），用 `downloads` 读取下载记录数据；`open` / `goto` 只接受 HTTP(S) 网址，遇到 `chengzi://` 会报错并给出正确地址和应改用的 `panel`。

## 设计文档

`docs/` 是目标设计，不是已通过的验收清单：

- `agent-stack.md`、`tools-spec.md`、`codemode-spec.md`：Agent 栈、工具与代码模式
- `agent-ui-spec.md`、`composer-spec.md`、`ui-components.md`：界面与输入框规范
- `concurrency.md` 介绍会话、标签页组和并发
- `manual-test-cases.md`：人工测试用例
