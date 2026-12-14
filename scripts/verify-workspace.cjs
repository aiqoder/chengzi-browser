/**
 * 验收默认工作目录：downloads/yyyy-mm-dd/会话id
 *
 * 1) Workspaces.session 真的建出可写目录
 * 2) 这个目录能直接当工作目录用（读、写、找），不因位于应用数据目录而被拒
 * 3) 应用数据目录的其他位置仍然被拒绝（放行只针对 downloads 子树）
 * 4) 用户在别的目录选工作目录不受影响
 *
 * 用法：npm run verify:workspace
 */
const { app } = require('electron')
const { mkdtemp, mkdir, readFile, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { build } = require('esbuild')

async function main() {
  const outfile = join(await mkdtemp(join(tmpdir(), 'cz-ws-')), 'workspace.cjs')
  await build({
    entryPoints: ['src/main/workspace.ts'], bundle: true, platform: 'node', format: 'cjs',
    outfile, external: ['electron'], logLevel: 'error'
  })
  const { Workspaces } = require(outfile)
  const directory = await mkdtemp(join(tmpdir(), 'cz-home-'))
  const workspaces = new Workspaces(directory)
  const results = {}
  const sessionId = '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b'

  try {
    const root = await workspaces.session(sessionId)
    results.created = root
    results.shape = /\/downloads\/\d{4}-\d{2}-\d{2}\/0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b$/.test(root)
    results.defaultMatches = workspaces.defaultPath(sessionId) === root

    // 直接当工作目录用：写、读、找
    const file = join(root, 'note.txt')
    await writeFile(file, 'hello')
    const listing = await workspaces.execute('find', { pattern: '*.txt' }, {
      root, sessionId, signal: new AbortController().signal, private: true
    })
    results.find = listing
    const read = await workspaces.execute('read', { file_path: 'note.txt' }, {
      root, sessionId, signal: new AbortController().signal, private: true
    })
    results.read = read.data.lines.map(item => item.content)
    // 父目录必须自己先建好（与既有约定一致）
    await mkdir(join(root, 'sub'), { recursive: true })
    const written = await workspaces.execute('write', { file_path: 'sub/a.txt', content: 'ok' }, {
      root, sessionId, signal: new AbortController().signal, private: true
    }).catch(error => ({ error: error.message }))
    results.write = written

    // 应用数据目录的其他位置仍然被拒绝
    const outside = join(directory, 'providers.json')
    await writeFile(outside, '{}')
    try {
      await workspaces.execute('read', { file_path: outside }, {
        root: directory, sessionId, signal: new AbortController().signal, private: true
      })
      results.appDir = 'no error'
    } catch (error) { results.appDir = error.message }

    // downloads 子树里但不是会话目录：也允许（下载区本来就该可读）
    const downloads = join(directory, 'downloads')
    await mkdir(downloads, { recursive: true })
    await writeFile(join(downloads, 'manual.txt'), 'x')
    try {
      const data = await workspaces.execute('read', { file_path: join(downloads, 'manual.txt') }, {
        root: downloads, sessionId, signal: new AbortController().signal, private: true
      })
      results.downloadsRoot = data.data.lines.map(item => item.content)
    } catch (error) { results.downloadsRoot = error.message }

    // 用户自选的普通目录照旧
    const project = await mkdtemp(join(tmpdir(), 'cz-proj-'))
    await writeFile(join(project, 'demo.txt'), 'demo')
    const projectData = await workspaces.execute('read', { file_path: 'demo.txt' }, {
      root: project, sessionId, signal: new AbortController().signal, private: true
    })
    results.project = projectData.data.lines.map(item => item.content)
    await rm(project, { recursive: true, force: true })
    results.sessionFile = await readFile(file, 'utf8')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
  console.log(JSON.stringify(results, null, 2))
  app.exit(0)
}

app.whenReady().then(main).catch(error => {
  console.error(error)
  app.exit(1)
})
