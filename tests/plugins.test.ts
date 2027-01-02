// node --import jiti/register --test tests/plugins.test.ts
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { buildSync } from 'esbuild'
import { EventEmitter } from 'node:events'
import { runInNewContext } from 'node:vm'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { matchesPlugin } from '../src/shared/extensions.ts'
import { contentCode, pack, unpack, parsePlugin } from '../src/main/extensions/package.ts'
import { invokeNode } from '../src/main/extensions/node.ts'
import { ExtensionManager } from '../src/main/extensions/manager.ts'
import { createBrowserAgent } from '../src/main/browser-agent.ts'

const info = {
  id: 'demo', name: '示例', version: '1', matches: ['*://*.example.org/posts/*/view*'],
  exclude: ['https://example.org/posts/private/*']
}
const files = {
  'plugin.json': JSON.stringify(info),
  'content.js': 'document.title = "已加载"',
  'index.html': '<p>你好</p>',
  'node.cjs': 'module.exports = async data => require("node:path").basename(data)'
}

test('域名边界、根域、子域、端口、路径和排除规则', () => {
  for (const url of ['http://a.b.example.org:8080/posts/1/view', 'https://example.org/posts/a/view?q=1#x']) {
    assert(matchesPlugin(info, url), url)
  }
  for (const url of ['https://badexample.org/posts/1/view', 'https://example.org.bad/posts/1/view',
    'https://example.org/posts/private/view', 'https://example.org/posts/1', 'file:///posts/1/view', 'chengzi://extensions']) {
    assert.equal(matchesPlugin(info, url), false, url)
  }
})

test('ZIP 往返保留源码，导入默认停用，不接受额外路径、旧版安装包或损坏内容', async () => {
  const zip = pack(files)
  assert.deepEqual(await unpack(zip), parsePlugin(files))
  for (const name of ['../test', 'manifest.json', 'demo/index.html']) {
    await assert.rejects(unpack(pack({ ...files, [name]: 'test' })))
  }
  zip[zip.indexOf('document.title')] ^= 1
  await assert.rejects(unpack(zip), /校验/)
})

test('拒绝无效清单、错误脚本和超大文件', () => {
  for (const matches of [[], ['file://*/*'], ['https://bad*example.com/*']]) {
    assert.throws(() => parsePlugin({ ...files, 'plugin.json': JSON.stringify({ ...info, matches }) }))
  }
  assert.throws(() => parsePlugin({ ...files, 'content.js': 'const =' }))
  assert.throws(() => parsePlugin({ ...files, 'index.html': 'a'.repeat(1024 * 1024) }))
})

test('系统 PATH 为空时，插件仍在 Electron 同一进程的内置 Node.js 线程中运行', t => {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-runtime-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const outfile = join(dir, 'runtime.cjs')
  const electron = createRequire(import.meta.url)('electron')
  buildSync({
    stdin: { contents: `
      import { invokeNode } from './src/main/extensions/node'
      import assert from 'node:assert/strict'
      assert.ok(process.versions.electron)
      const code = "module.exports = data => [process.pid, process.versions.node, require('node:worker_threads').isMainThread, require('node:path').basename(data)]"
      invokeNode(code, '/tmp/demo', new AbortController().signal).then(result => {
        assert.deepEqual(result, [process.pid, process.versions.node, false, 'demo'])
        console.log('passed')
      })
    `, resolveDir: process.cwd() },
    platform: 'node', bundle: true, outfile
  })
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (/^(path|node_path|node_options)$/i.test(key)) delete env[key]
  const result = execFileSync(electron, [outfile], {
    env: { ...env, PATH: '', ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 15000, stdio: 'pipe'
  })
  assert.equal(result.trim(), 'passed')
})

test('Node 调用传递参数、错误和取消信号', async () => {
  const controller = new AbortController()
  assert.equal(await invokeNode(files['node.cjs'], '/tmp/example', controller.signal), 'example')
  await assert.rejects(invokeNode('throw Error("missing")', null, controller.signal), /missing/)
  const pending = invokeNode('module.exports = () => new Promise(() => {})', null, controller.signal)
  controller.abort()
  await assert.rejects(pending, /已关闭/)
})

test('聊天创建插件后自动启用并持久化，拒绝重复 ID 和定时任务写入', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const win = { isDestroyed: () => true }
  const init = () => new ExtensionManager(win as never, dir, '', () => undefined)
  const host = { extensions: init(), agentStep() {} }
  const agent = (tab: { id?: string }) => createBrowserAgent(host as never, tab, {} as never,
    'test', new AbortController().signal, () => {}, dir)
  const input = { action: 'createPlugin', value: JSON.stringify(files) }
  await assert.rejects(agent({}).run(input), /定时任务/)
  const chat = agent({ id: 'tab' })
  const created = await chat.run(input)
  assert.equal(created.enabled, true)
  assert.equal((await host.extensions.change())[0].enabled, true)
  await assert.rejects(chat.run(input), /已存在/)
  const restored = init()
  const { files: _, ...summary } = parsePlugin(files)
  assert.equal(summary.icon, '🧩')
  assert.deepEqual(await restored.change(), [{ ...summary, enabled: true }])
  restored.dispose(true)
  assert.deepEqual(await init().change(), [])
})

test('脚本只在匹配的主文档就绪或站内地址变化时运行，停用后不再注入', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'plugins.json'), JSON.stringify([{ files, enabled: true }]))
  const manager = new ExtensionManager({ isDestroyed: () => true } as never, dir, '', () => undefined)
  let address = 'https://example.org/posts/1/view'
  const document = { title: '' }
  const page = Object.assign(new EventEmitter(), {
    getURL: () => address,
    mainFrame: { executeJavaScript: (code: string) => runInNewContext(code, { document }) }
  })
  manager.attach(page as never, () => true)
  const navigate = (main = true) => page.emit('did-navigate-in-page', {}, address, main)
  navigate()
  assert.equal(document.title, '')
  page.emit('dom-ready')
  assert.equal(document.title, '已加载')
  document.title = ''
  navigate()
  assert.equal(document.title, '')
  address = 'https://example.org/posts/2/view'
  navigate(false)
  assert.equal(document.title, '')
  navigate()
  assert.equal(document.title, '已加载')
  document.title = ''
  address = 'https://example.org/posts/private/view'
  navigate()
  assert.equal(document.title, '')
  await manager.change({ type: 'toggle', id: info.id })
  address = 'https://example.org/posts/3/view'
  navigate()
  assert.equal(document.title, '')
})

test('配置校验、本地持久化和 ZIP 默认值', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-settings-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const init = () => new ExtensionManager({ isDestroyed: () => true } as never, dir, '', () => undefined)
  const settings = [
    { key: 'show', label: '显示', type: 'checkbox', default: true },
    { key: 'title', label: '标题', type: 'text', default: '' },
    { key: 'limit', label: '数量', type: 'number', default: 5 },
    { key: 'mode', label: '模式', type: 'select', options: ['A', 'B'], default: 'A' }
  ]
  const source = (fields = settings) => ({ ...files, 'plugin.json': JSON.stringify({ ...info, settings: fields }) })
  assert.throws(() => parsePlugin(source([...settings, settings[0]])))
  assert.throws(() => parsePlugin(source([{ ...settings[3], default: 'C' }])))
  const manager = init()
  manager.createFromAgent(JSON.stringify(source()))
  const values = { show: false, title: '本地设置', limit: 0, mode: 'B' }
  const change = { type: 'configure' as const, id: info.id, values }
  await manager.change(change)
  for (const patch of [{ show: 1 }, { limit: Infinity }, { mode: 'C' }, { extra: true }]) {
    await assert.rejects(manager.change({ ...change, values: { ...values, ...patch } }))
  }
  const [item] = await init().change()
  assert.deepEqual(item.values, values)
  assert.equal(await runInNewContext(contentCode('return pluginSettings.title', item.values)), '本地设置')
  assert.deepEqual((await unpack(pack(source()))).values, { show: true, title: '', limit: 5, mode: 'A' })
})

test('插件图标只接受本地字符和内嵌 PNG，ID 和版本必填', () => {
  const parse = (patch: object) => parsePlugin({ ...files, 'plugin.json': JSON.stringify({ ...info, ...patch }) })
  assert.equal(parse({ icon: '📄' }).icon, '📄')
  for (const patch of [{ icon: 'https://example.org/icon.png' }, { icon: '' }, { id: '' }, { version: '' }]) {
    assert.throws(() => parse(patch))
  }
})

test('去修改绑定插件，原地保存并保留兼容配置，拒绝越权、过期和无效写入', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-edit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const settings = [{ key: 'text', type: 'text', label: '文字', default: '' }]
  const original = { ...files, 'plugin.json': JSON.stringify({ ...info, settings }) }
  writeFileSync(join(dir, 'plugins.json'), JSON.stringify([{ files: original, enabled: true, pinned: true }]))
  const init = () => new ExtensionManager({ isDestroyed: () => true } as never, dir, '', () => undefined)
  const extensions = init()
  const events: unknown[] = []
  const agent = (pluginId?: string, tab: { id?: string } = { id: 'tab' }) =>
    createBrowserAgent({ extensions, agentStep() {} } as never, tab, {} as never,
      'test', new AbortController().signal, event => events.push(event), dir, undefined, pluginId)
  const read = { action: 'readPlugin', target: info.id }
  const update = (patch: object) => ({ action: 'updatePlugin', target: info.id, value: JSON.stringify(patch) })
  const manifest = { ...info, version: '2', settings: [...settings,
    { key: 'enabled', type: 'checkbox', label: '开关', default: true }] }
  const change = update({ 'plugin.json': JSON.stringify(manifest),
    'content.js': [{ from: '已加载', to: '已更新' }], 'node.cjs': null })
  const chat = agent(info.id)
  await assert.rejects(agent().run(read), /去修改/)
  await assert.rejects(agent(info.id, {}).run(read), /定时任务/)
  await assert.rejects(chat.run({ ...read, target: 'other' }), /去修改/)
  await assert.rejects(chat.run(change), /先读取/)
  assert.deepEqual(JSON.parse(await chat.run(read)), original)
  const parallel = agent(info.id)
  await parallel.run(read)
  await assert.rejects(chat.run(update({ 'plugin.json': JSON.stringify({ ...info, id: 'other' }) })), /ID/)
  await assert.rejects(chat.run(update({ 'content.js': 'const =' })))
  await assert.rejects(chat.run(update({ 'other.js': 'test' })))
  assert.equal((await extensions.change())[0].enabled, true)
  await extensions.change({ type: 'configure', id: info.id, values: { text: '私有配置' } })
  await extensions.change({ type: 'toggle', id: info.id })
  assert.equal((await extensions.change())[0].enabled, false)
  const updated = await chat.run(change)
  assert.equal(updated.enabled, true)
  await assert.rejects(parallel.run(change), /重新读取/)
  const restored = init()
  const items = await restored.change()
  assert.equal(items.length, 1)
  assert.equal(items[0].version, '2')
  assert.equal(items[0].enabled, true)
  assert.equal(items[0].pinned, true)
  assert.deepEqual(items[0].values, { text: '私有配置', enabled: true })
  const result = JSON.parse(restored.edit(info.id).read(0))
  assert.equal(result['content.js'], 'document.title = "已更新"')
  assert.equal(result['index.html'], files['index.html'])
  assert.equal(result['node.cjs'], undefined)
  assert.doesNotMatch(JSON.stringify(result), /私有配置/)
  assert.doesNotMatch(JSON.stringify(events), /document.title|已更新|私有配置/)
})
