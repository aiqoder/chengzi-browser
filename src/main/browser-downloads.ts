import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { shell, type DownloadItem, type Session, type WebContents } from 'electron'
import { type Download, type ExtraAction } from '../shared/browser-extra'
import { httpUrl } from './browser-store'

interface Transfer {
  source?: number
  session: Session
  info: Download
  item?: DownloadItem
  path?: string
}

// Paths never come from the renderer. Downloads land straight in the data
// directory; a native Save As would interrupt whatever the user is doing.
export class Downloads {
  private readonly transfers = new Map<string, Transfer>()
  private timer?: NodeJS.Timeout

  constructor(private readonly directory: string, private readonly publish: () => void) {}

  /**
   * Pick a path that does not collide with an existing file, so silently
   * saving never overwrites anything the user already has.
   */
  private freePath(name: string): string {
    const target = join(this.directory, name)
    if (!existsSync(target)) return target
    const extension = extname(name)
    const stem = extension ? name.slice(0, -extension.length) : name
    for (let index = 2; index < 1000; index++) {
      const candidate = join(this.directory, `${stem} (${index})${extension}`)
      if (!existsSync(candidate)) return candidate
    }
    return join(this.directory, `${stem} (${Date.now()})${extension}`)
  }

  attach(ses: Session, allowed: () => boolean) {
    const start = (event: Electron.Event, item: DownloadItem, source?: WebContents) => {
      if (!allowed() || !httpUrl(item.getURL()) || item.getURLChain().some(url => !httpUrl(url))) {
        event.preventDefault()
        return
      }
      const name = basename(item.getFilename()).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '') || '下载文件'
      // 必须显式 setSavePath 才会跳过系统「另存为」弹窗；
      // 只设 setSaveDialogOptions 等于主动把弹窗调出来。
      let path: string | undefined
      try {
        mkdirSync(this.directory, { recursive: true, mode: 0o700 })
        path = this.freePath(name)
        item.setSavePath(path)
      } catch {
        // 目录不可写时没有更好的选择，只能让 Electron 退回默认行为
      }
      const info: Download = {
        time: Date.now(), host: new URL(item.getURL()).hostname,
        id: randomUUID(), name, status: 'progressing', received: 0, total: item.getTotalBytes()
      }
      const transfer: Transfer = { info, item, path, source: source?.id, session: ses }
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

  state(session?: Session): Download[] {
    return [...this.transfers.values()].filter(t => !session || t.session === session).reverse().map(t => ({ ...t.info }))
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

  busy(session?: Session) {
    return [...this.transfers.values()].some(t => t.item && (!session || t.session === session))
  }

  downloading(source: number) {
    return [...this.transfers.values()].some(t => t.item && t.source === source)
  }

  forget() {
    for (const [id, t] of this.transfers) {
      if (!t.item) this.transfers.delete(id)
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
