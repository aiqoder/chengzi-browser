/**
 * 验收「查看网页源代码」：右键菜单走 Browser.viewSource()，
 * 需要确认标签 URL 保留 view-source: 前缀、标题按内层域名生成、
 * 刷新不丢前缀、恢复标签也能还原、而普通导航仍只认 http(s)。
 *
 * 用法：npm run verify:source（先构建，再在 Electron 里跑）
 */
const { app, BrowserWindow } = require('electron')
const { mkdtemp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { createServer } = require('node:http')
const { build } = require('esbuild')

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

async function main() {
  const outfile = join(await mkdtemp(join(tmpdir(), 'cz-src-')), 'browser.cjs')
  await build({
    entryPoints: ['src/main/browser.ts'], bundle: true, platform: 'node', format: 'cjs',
    outfile, external: ['electron'], logLevel: 'error'
  })
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'text/html')
    res.end('<h1 id="hi">Hello</h1><p>source test</p>')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const inner = `http://127.0.0.1:${server.address().port}/`
  const directory = await mkdtemp(join(tmpdir(), 'cz-src-home-'))
  const win = new BrowserWindow({ show: false, width: 900, height: 700 })
  const { Browser } = require(outfile)
  const results = {}

  try {
    const browser = new Browser(win, directory, () => {})
    await browser.act({ type: 'open', url: inner })
    await wait(600)
    const current = () => browser.state().tabs.find(t => t.id === browser.state().active)
    results.plainUrl = current().url

    // 打开源代码页
    browser.viewSource()
    await wait(900)
    const source = current()
    results.sourceTabs = browser.state().tabs.length
    results.sourceUrl = source.url
    results.sourceTitle = source.title
    results.sourceFavicon = source.favicon
    results.prefixed = source.url === `view-source:${inner}`

    // 同一标签内重新加载不应丢前缀
    await browser.act({ type: 'reload' })
    await wait(700)
    results.reloadUrl = current().url

    // 地址栏/导航传入 view-source 应该被接受
    await browser.act({ type: 'navigate', url: `view-source:${inner}?again=1` })
    await wait(700)
    results.navigateUrl = current().url

    // 非 http(s) 仍应被拒绝
    try {
      await browser.act({ type: 'navigate', url: 'javascript:alert(1)' })
      results.rejected = false
    } catch { results.rejected = true }
    try {
      await browser.act({ type: 'navigate', url: 'view-source:javascript:alert(1)' })
      results.rejectedSource = false
    } catch { results.rejectedSource = true }

    // 恢复标签：saveTabs 写入的 view-source 页应能原样回来
    await browser.dispose()
    const reopened = new Browser(win, directory, () => {})
    await wait(600)
    results.restored = reopened.state().tabs.map(t => t.url)
    await reopened.dispose()
  } finally {
    server.close()
    await rm(directory, { recursive: true, force: true })
    win.destroy()
  }
  console.log(JSON.stringify(results, null, 2))
}

app.whenReady().then(() => main().then(() => app.exit(0), error => { console.error(error); app.exit(1) }))
