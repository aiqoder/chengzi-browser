// npm run build && node_modules/.bin/electron scripts/verify-plugins.cjs
const { app, BrowserWindow, dialog } = require('electron')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { createServer } = require('node:http')
const { strict: assert } = require('node:assert')
const { build } = require('esbuild')
const directory = mkdtempSync(join(tmpdir(), 'cz-plugin-'))
app.setPath('userData', directory)

async function verify() {
  const outfile = join(directory, 'runtime.cjs')
  await build({
    stdin: { contents: "export { ExtensionManager } from './src/main/extensions/manager'; export { createBrowserAgent } from './src/main/browser-agent'", resolveDir: process.cwd() },
    bundle: true, platform: 'node', format: 'cjs', outfile, external: ['electron']
  })
  const { ExtensionManager, createBrowserAgent } = require(outfile)
  const server = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html')
    res.end('<title>Orange</title><h1>42</h1>')
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const win = new BrowserWindow({ show: false })
  const page = new BrowserWindow({ show: false }).webContents
  const init = () => new ExtensionManager(win, directory, resolve('dist/preload/extensions.cjs'), () => page)
  const manager = init()
  const host = { extensions: manager, agentStep() {} }
  const agent = tab => createBrowserAgent(host, tab, {}, 'test', new AbortController().signal, () => {}, directory)
  const id = 'demo'
  const value = JSON.stringify({
    'plugin.json': JSON.stringify({ id, name: '测试', version: '1',
      settings: [{ key: 'size', type: 'number', label: '大小', default: 1 }], matches: ['http://127.0.0.1/a*'] }),
    'content.js': 'window.size = pluginSettings.size; window.runs = (window.runs || 0) + 1',
    'index.html': '<button>Demo</button>',
    'node.cjs': `module.exports = async data => ({
      name: require('node:path').basename(data), pid: process.pid, version: process.versions.node
    })`
  })
  const input = { action: 'createPlugin', value }
  await assert.rejects(agent({}).run(input), /定时任务/)
  assert.equal((await agent({ id: 'tab' }).run(input)).enabled, true)
  const zip = join(directory, 'demo.zip')
  dialog.showMessageBox = async () => ({ response: 1 })
  dialog.showSaveDialog = async () => ({ filePath: zip })
  dialog.showOpenDialog = async () => ({ filePaths: [zip] })
  const change = type => manager.change({ id, type })
  await change('export')
  await change('remove')
  const [imported] = await change('import')
  assert.equal(imported.id, id)
  assert.equal(imported.enabled, false)
  assert.equal(imported.hasPopup, true)
  assert.equal('files' in imported, false)
  await change('toggle')
  await manager.change({ type: 'configure', id, values: { size: 42 } })
  manager.dispose(false)
  const restored = init()
  restored.attach(page, () => true)
  const url = 'http://127.0.0.1:' + server.address().port
  await page.loadURL(url + '/a')
  assert.equal(await page.executeJavaScript('typeof chengzi'), 'undefined')
  assert.equal(await page.executeJavaScript('window.runs'), 1)
  await page.executeJavaScript("history.pushState({}, '', '/abc')")
  await restored.change({ type: 'run', id })
  const popup = win.getChildWindows()[0]
  const call = code => popup.webContents.executeJavaScript(code)
  assert.equal(await call('chengzi.page("window.runs")'), 2)
  assert.equal(await call('chengzi.page("window.size")'), 42)
  assert.deepEqual(await call('chengzi.settings()'), { size: 42 })
  assert.equal(await call(`chengzi.page("document.querySelector('h1').textContent")`), '42')
  assert.deepEqual(await call('chengzi.node("/tmp/ok")'), {
    name: 'ok', pid: process.pid, version: process.versions.node
  })
  await page.loadURL(url + '/other')
  assert(popup.isDestroyed())
  assert.equal(await page.executeJavaScript('window.runs'), undefined)
  await assert.rejects(restored.change({ type: 'run', id }), /匹配/)
  restored.dispose(true)
  server.close()
  console.log('Plugin integration passed')
}

app.whenReady().then(verify).then(() => app.exit(0), error => { console.error(error); app.exit(1) })
app.on('quit', () => rmSync(directory, { force: true, recursive: true }))
