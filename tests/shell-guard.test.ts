// node --experimental-strip-types --test tests/shell-guard.test.ts
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { dependencyDir, shellRemoves } from '../src/main/shell-guard.ts'

test('依赖库目录名可以整棵删除，普通目录不行', () => {
  for (const name of ['node_modules', 'Node_Modules', '.venv', 'venv', 'vendor', 'Pods', 'site-packages']) {
    assert.equal(dependencyDir(name), true, name)
  }
  for (const name of ['src', 'dist', 'build', '.git', '.env', 'env', 'packages', 'target']) {
    assert.equal(dependencyDir(name), false, name)
  }
})

test('bash 里的删除命令会被拒绝', () => {
  for (const command of [
    'rm -rf src',
    '/bin/rm file.txt',
    'command rm -rf node_modules',
    'sudo rm -rf venv',
    'ls && rm a.txt',
    'find . -delete',
    'find . -exec rm {} +',
    'git clean -fd',
    'git -C app clean -fd',
    'bash -c "rm -rf dist"',
    'echo $(rm -rf tmp)'
  ]) {
    assert.ok(shellRemoves(command, false), command)
  }
})

test('普通命令不会被当成删除', () => {
  for (const command of ['ls src', 'npm test', 'git status', 'find . -name "*.ts"', 'echo hello', 'echo hello # rm -rf /', 'cat package.json']) {
    assert.equal(shellRemoves(command, false), null, command)
  }
})

test('Windows 命令遵守同样的删除限制', () => {
  for (const command of ['DEL a.txt', 'echo # & rd /s /q dist', 'cmd.exe /c "erase a"', 'powershell -Command "Remove-Item a"', '@del a', 'git.exe clean -fd']) {
    assert.ok(shellRemoves(command, true), command)
  }
  for (const command of ['npm run dev', 'dir C:\\work', 'echo hi', 'node -e "console.log(1)"']) {
    assert.equal(shellRemoves(command, true), null, command)
  }
})
