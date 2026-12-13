import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { shell, type DownloadItem, type Session } from 'electron'
import { isPrivate, type Download, type ExtraAction } from '../shared/browser-extra'
import { httpUrl } from './browser-store'

interface Transfer {
  info: Download
  item?: DownloadItem
  path?: string
}

// Paths never come from the renderer. Only an explicit native Save As can create a file.
export class Downloads {
  private readonly transfers = new Map<string, Transfer>()
  private timer?: NodeJS.Timeout

  constructor(private readonly directory: string, private readonly publish: () => void) {}

  attach(ses: Session, profile: string, allowed: () => boolean) {
    const start = (event: Electron.Event, item: DownloadItem) => {
      if (!allowed() || !httpUrl(item.getURL()) || item.getURLChain().some(url => !httpUrl(url))) {
        event.preventDefault()
        return
      }
      const name = basename(item.getFilename()).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '') || '下载文件'
      let defaultPath: string | undefined
      try {
        mkdirSync(this.directory, { recursive: true, mode: 0o700 })
        defaultPath = join(this.directory, name)
      } catch { /* Let the user select a writable location. */ }
      item.setSaveDialogOptions({
        title: '下载文件', buttonLabel: '保存', defaultPath,
        properties: isPrivate(profile) ? ['showOverwriteConfirmation', 'dontAddToRecent'] : ['showOverwriteConfirmation']
      })
      const info: Download = {
        time: Date.now(), host: new URL(item.getURL()).hostname,
        id: randomUUID(), profile, name, status: 'progressing', received: 0, total: item.getTotalBytes()
      }
      const transfer: Transfer = { info, item }
      this.transfers.set(info.id, transfer)
      const update = () => {
        info.received = item.getReceivedBytes()
        info.total = item.getTotalBytes()
        if (item.getSavePath()) info.name = basename(item.getSavePath())
      }
      item.on('updated', (_event, state) => {
        if (!transfer.item) return
        update()
        info.status = item.isPaused() || state === 'interrupted' ? 'paused' : 'progressing'
        this.timer ??= setTimeout(() => { this.timer = undefined; this.publish() }, 200)
      })
      item.once('done', (_event, status) => {
        if (!transfer.item) return
        update()
        info.status = status
        if (status === 'completed') transfer.path = item.getSavePath()
        transfer.item = undefined
        const finished = [...this.transfers.values()].filter(t => !t.item)
        if (finished.length > 100) this.transfers.delete(finished[0].info.id)
        this.publish()
      })
      this.publish()
    }
    ses.on('will-download', start)
    return () => { ses.off('will-download', start) }
  }

  state(): Download[] {
    return [...this.transfers.values()].reverse().map(t => ({ ...t.info }))
  }

  act({ id, operation }: Extract<ExtraAction, { type: 'download' }>) {
    const transfer = this.transfers.get(id)
    if (!transfer) throw new Error('下载记录已移除')
    const { item, info, path } = transfer
    if (operation === 'reveal') {
      if (!path || !existsSync(path)) throw new Error('文件不存在或已移动')
      shell.showItemInFolder(path)
    } else if (operation === 'forget' && !item) this.transfers.delete(id)
    else if (operation === 'cancel' && item) item.cancel()
    else if (operation === 'pause' && item) {
      item.pause()
      info.status = 'paused'
    } else if (operation === 'resume' && item) {
      if (!item.canResume()) throw new Error('暂时无法继续，请取消后重新下载')
      item.resume()
      info.status = 'progressing'
    } else throw new Error('下载状态已变化')
    this.publish()
  }

  busy(profile: string) {
    return [...this.transfers.values()].some(t => t.item && t.info.profile === profile)
  }

  forget(profile: string) {
    for (const [id, t] of this.transfers) {
      if (t.info.profile === profile && !t.item) this.transfers.delete(id)
    }
  }

  dispose() {
    clearTimeout(this.timer)
    for (const transfer of this.transfers.values()) {
      const item = transfer.item
      transfer.item = undefined
      item?.cancel()
    }
    this.transfers.clear()
  }
}
