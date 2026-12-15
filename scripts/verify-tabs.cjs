/**
 * 验收标签页右键菜单背后的动作：在右侧新建、复制、站点静音、
 * 关闭其他/右侧/左侧，以及静音标记能随会话恢复。
 *
 * 用法：npm run verify:tabs（先构建，再在 Electron 里跑）
 */
const { app, BrowserWindow } = require('electron')
const { mkdtemp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { createServer } = require('node:http')
const { build } = require('esbuild')

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

async function main() {
  const outfile = join(await mkdtemp(join(tmpdir(), 'cz-tabs-')), 'browser.cjs')
  await build({
    entryPoints: ['src/main/browser.ts'], bundle: true, platform: 'node', format: 'cjs',
    outfile, external: ['electron'], logLevel: 'error'
  })
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'text/html')
    res.end(`<h1>${req.url}</h1>`)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const directory = await mkdtemp(join(tmpdir(), 'cz-tabs-home-'))
  const win = new BrowserWindow({ show: false, width: 900, height: 700 })
  const { Browser } = require(outfile)
  const results = {}

  try {
    const browser = new Browser(win, directory, () => {})
    const tabs = () => browser.state().tabs
    const idOf = path => tabs().find(t => t.url === `${base}${path}`).id
    const urls = () => tabs().map(t => t.url.replace(base, '') || 'blank')

    for (const path of ['/a', '/b', '/c', '/d']) await browser.act({ type: 'open', url: `${base}${path}` })
    results.opened = urls()

    // 在右侧新建标签页：插到指定标签之后，而不是末尾
    await browser.act({ type: 'open', profile: tabs()[0].profile, after: idOf('/b') })
    results.inserted = urls()

    // 复制标签：紧挨着原标签插入一份同地址的新标签
    await browser.act({ type: 'duplicate', id: idOf('/b') })
    results.duplicated = urls()

    // 站点静音：同源标签一起静音，只在当前空间生效
    await browser.act({ type: 'mute', id: idOf('/b'), muted: true })
    results.muted = tabs().filter(t => t.url.startsWith(base)).map(t => ({ path: t.url.slice(base.length), muted: !!t.muted }))
    await browser.act({ type: 'mute', id: idOf('/b'), muted: false })
    results.unmuted = tabs().filter(t => t.url.startsWith(base)).every(t => !t.muted)

    // 关闭右侧：/b 之后的全部关闭
    await browser.act({ type: 'close-right', id: idOf('/b') })
    results.right = urls()

    // 关闭左侧：/b 之前的全部关闭，只剩它自己
    await browser.act({ type: 'close-left', id: idOf('/b') })
    results.left = urls()

    // 从 /b 再开两个，关闭其他只留 /b
    await browser.act({ type: 'open', url: `${base}/e` })
    await browser.act({ type: 'open', url: `${base}/f` })
    await browser.act({ type: 'close-others', id: idOf('/b') })
    results.others = urls()
    results.othersActive = browser.state().tabs.find(t => t.id === browser.state().active).url.replace(base, '')

    // 重新加载指定标签（非当前激活）
    await browser.act({ type: 'open', url: `${base}/g` })
    const g = idOf('/g')
    await browser.act({ type: 'switch', id: idOf('/b') })
    await browser.act({ type: 'reload', id: g })
    results.reloaded = tabs().find(t => t.id === g).loading !== undefined

    // 静音标记随 tabs.json 恢复
    await browser.act({ type: 'mute', id: idOf('/b'), muted: true })
    await browser.dispose()
    const reopened = new Browser(win, directory, () => {})
    results.restored = reopened.state().tabs.map(t => ({ path: t.url.replace(base, ''), muted: !!t.muted }))
    await reopened.dispose()
  } finally {
    server.close()
    await rm(directory, { recursive: true, force: true })
    win.destroy()
  }
  console.log(JSON.stringify(results, null, 2))
}

app.whenReady().then(() => main().then(() => app.exit(0), error => { console.error(error); app.exit(1) }))
