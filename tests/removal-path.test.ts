// node --experimental-strip-types --test tests/removal-path.test.ts
import { strict as assert } from 'node:assert'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { WorkspaceFiles } from '../src/main/workspace-files.ts'
import { Workspaces } from '../src/main/workspace.ts'

test('删除路径允许依赖库目录，拒绝隐藏文件和工作目录本身', () => {
  const root = mkdtempSync(join(tmpdir(), 'chengzi-rm-'))
  try {
    const files = new WorkspaceFiles([])
    assert.equal(files.removalTarget(root, '.venv'), join(root, '.venv'))
    assert.equal(files.removalTarget(root, 'node_modules'), join(root, 'node_modules'))
    assert.equal(files.removalTarget(root, 'src/app.ts'), join(root, 'src/app.ts'))
    assert.throws(() => files.removalTarget(root, '.env'), /隐藏、敏感/)
    assert.throws(() => files.removalTarget(root, '.git'), /隐藏、敏感/)
    assert.throws(() => files.removalTarget(root, '.'), /工作目录本身/)
    assert.throws(() => files.removalTarget(root, '../outside'), /路径无效/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('rm 只整棵删除依赖库，bash 不能代替 rm', async () => {
  const data = mkdtempSync(join(tmpdir(), 'chengzi-data-'))
  const project = mkdtempSync(join(tmpdir(), 'chengzi-proj-'))
  const workspaces = new Workspaces(data)
  const ctx = { root: project, sessionId: 'session-test', signal: AbortSignal.timeout(10_000), private: true }
  try {
    assert.equal(workspaces.useTrash, true)
    workspaces.setUseTrash(false)
    assert.equal(new Workspaces(data).useTrash, false)
    mkdirSync(join(project, 'src'))
    writeFileSync(join(project, 'src', 'a.txt'), 'keep')
    mkdirSync(join(project, 'node_modules', 'pkg'), { recursive: true })
    writeFileSync(join(project, 'node_modules', 'pkg', 'index.js'), '')
    mkdirSync(join(project, 'app-venv', 'bin'), { recursive: true })
    writeFileSync(join(project, 'app-venv', 'pyvenv.cfg'), 'home = /usr/bin\n')
    writeFileSync(join(project, 'app-venv', 'bin', 'python'), '')
    await assert.rejects(workspaces.remove('src', ctx), /不能删除整个文件夹/)
    assert.deepEqual(await workspaces.remove('src/a.txt', ctx), { ok: true, path: 'src/a.txt', kind: 'file' })
    assert.deepEqual(await workspaces.remove('node_modules', ctx), { ok: true, path: 'node_modules', kind: 'directory' })
    assert.deepEqual(await workspaces.remove('app-venv', ctx), { ok: true, path: 'app-venv', kind: 'directory' })
    await assert.rejects(workspaces.shell('rm -rf src', ctx), /请用 rm 工具/)
    const win = process.platform === 'win32'
    assert.deepEqual(await workspaces.shell(win ? 'echo hi' : 'printf hi', ctx),
      { ok: true, stdout: win ? 'hi\r\n' : 'hi', stderr: '' })
  } finally {
    rmSync(data, { recursive: true, force: true })
    rmSync(project, { recursive: true, force: true })
  }
})
