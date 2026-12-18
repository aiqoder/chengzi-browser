import { app, dialog, shell, type BrowserWindow } from 'electron'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { chmod, copyFile, rename, rm } from 'node:fs/promises'
import { download, latest, releases, verified } from './update-download'
import { isNewer, type PackageInfo } from './release'
import type { UpdateStatus } from '../shared/types'

const mac = process.platform === 'darwin'
const windows = process.platform === 'win32'
const macInstructions = '本版未使用 Apple 开发者证书签名，无法自动替换。打开 DMG 并退出浏览器后，将「橙子浏览器」拖到「应用程序」，选择「替换」，再从「应用程序」启动。若系统阻止打开，请先核对来源，再到「系统设置 → 隐私与安全性」选择「仍要打开」。'

async function install(path: string, file: PackageInfo) {
  if (!await verified(path, file)) throw new Error('校验失败')
  if (mac) {
    if (await shell.openPath(path)) {
      shell.showItemInFolder(path)
      throw new Error('无法打开 DMG')
    }
  } else if (windows) {
    const installer = spawn(path, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore' })
    await once(installer, 'spawn')
    installer.unref()
  } else {
    const target = process.env.APPIMAGE
    if (!target) {
      shell.showItemInFolder(path)
      return
    }
    // Replace atomically, even when the update cache is on another volume.
    const temp = `${target}.${randomUUID()}.tmp`
    try {
      await copyFile(path, temp, constants.COPYFILE_EXCL)
      if (!await verified(temp, file)) throw new Error('校验失败')
      await chmod(temp, 0o755)
      await rename(temp, target)
    } finally {
      await rm(temp, { force: true })
    }
    app.relaunch({ execPath: target, args: [] })
  }
  app.quit()
}

export function createUpdater(win: BrowserWindow, home: string) {
  const abort = new AbortController()
  const { signal } = abort
  let status: UpdateStatus = { busy: false, message: app.isPackaged ? '自动检查并下载正式版' : '开发模式不下载更新' }
  let prompted = ''

  function report(message: string, busy = true) {
    status = { message, busy }
    if (!signal.aborted && !win.webContents.isDestroyed()) win.webContents.send('updateStatus', status)
  }

  async function check(manual = false) {
    if (status.busy || !app.isPackaged || signal.aborted) return
    report(manual ? '正在检查更新…' : '正在后台检查并下载更新')
    try {
      const { version, file, prefixes } = await latest(signal)
      if (!isNewer(version, app.getVersion())) return report('已是最新版本', false)
      if (manual) report(`正在下载 ${version}…`)
      const path = await download(home, version, file, signal, pct => {
        if (manual) report(`正在下载 ${version} · ${pct}%`)
      }, prefixes)
      if (signal.aborted) return
      const ready = `版本 ${version} 已就绪，再次检查即可安装`
      if (!manual && prompted === version) return report(ready, false)
      prompted = version
      report(`版本 ${version} 已下载`)
      const manualLinux = !mac && !windows && !process.env.APPIMAGE
      const { response } = await dialog.showMessageBox(win, {
        type: 'info', message: `橙子浏览器 ${version} 已下载并通过校验`,
        detail: (mac ? macInstructions : manualLinux ? '请给 AppImage 添加执行权限后手动运行。' :
          '安装会退出浏览器，请先保存工作。') + `\n\n${path}`,
        buttons: [mac ? '打开 DMG 并退出' : manualLinux ? '定位文件' : '立即安装', '稍后'],
        defaultId: 0, cancelId: 1
      })
      if (response !== 0 || signal.aborted) return report(ready, false)
      try {
        await install(path, file)
        report(ready, false)
      } catch {
        report('安装失败，请重新检查更新或手动下载安装包。', false)
        if (!signal.aborted) dialog.showErrorBox('无法安装更新', `请检查文件权限，或从以下地址重新下载：\n${releases}/latest`)
      }
    } catch {
      report('更新检查、下载或校验失败，请检查网络、代理和磁盘空间。', false)
    }
  }

  if (app.isPackaged) {
    const startup = setTimeout(() => void check(), 12_000)
    const periodic = setInterval(() => void check(), 6 * 60 * 60 * 1000)
    win.once('closed', () => {
      abort.abort()
      clearTimeout(startup)
      clearInterval(periodic)
    })
  }
  return { status: () => status, check: () => check(true) }
}
