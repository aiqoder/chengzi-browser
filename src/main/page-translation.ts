import { randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'
import { foreignLanguage, readingModes, translationTarget, type PageTranslation, type TranslationCommand } from '../shared/translation'
import type { Translations } from './translation'

/** 每次切换阅读模式都取消旧请求，导航前后的消息不能互用。 */
export class PageTranslator {
  state?: PageTranslation
  private token = ''
  private controller = new AbortController()
  private manual = false
  private used = 0

  constructor(
    private wc: WebContents,
    private service: Translations,
    private available: () => boolean,
    private update: () => void
  ) {
    const valid = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent, token: string) =>
      !!this.state && token === this.token && available() && event.senderFrame === wc.mainFrame
    wc.on('dom-ready', () => this.initialize())
    wc.once('destroyed', () => this.reset())
    wc.ipc.on('translation:language', (event, token, language) => {
      if (!valid(event, token) || typeof language !== 'string' || !/^[a-z]{2,3}$/.test(language)) return
      const settings = service.settings
      this.state!.language = language
      if (!this.manual && settings.automatic && foreignLanguage(language, translationTarget(settings))) {
        this.change(settings.mode, false)
      } else update()
    })
    wc.ipc.on('translation:status', (event, token, busy, error) => {
      if (!valid(event, token)) return
      if (this.state!.busy === busy && this.state!.error === error) return
      this.state!.busy = busy === true
      this.state!.error = typeof error === 'string' ? error.slice(0, 120) : undefined
      update()
    })
    wc.ipc.handle('translation:request', async (event, token, selection, texts) => {
      if (!valid(event, token) || (!selection && this.state!.mode === 'original') ||
          !Array.isArray(texts) || !texts.length || texts.length > 24 ||
          texts.some(text => typeof text !== 'string' || !text || text.length > 720) ||
          texts.join('').length > 4000) return { error: '翻译请求已失效' }
      // 限制自动加载内容在单个文档内产生的调用量。
      if (!selection) {
        const size = texts.join('').length
        if (this.used + size > 200000) return { error: '已达到本页翻译上限，可继续使用划词翻译' }
        this.used += size
      }
      try { return { results: await service.translate(texts, this.controller.signal) } }
      catch (error) { return { error: (error as Error).message } }
    })
  }

  reset() {
    this.controller.abort()
    this.state = undefined
    this.used = 0
  }

  initialize() {
    if (!this.available()) return
    this.state = { language: '', mode: 'original', busy: false }
    this.change('original', false)
  }

  change(mode: PageTranslation['mode'], manual = true) {
    if (!this.state || !this.available()) return false
    if (mode !== 'original' && !Object.hasOwn(readingModes, mode)) return false
    const settings = this.service.settings
    this.manual = manual
    this.controller.abort()
    this.controller = new AbortController()
    this.token = randomUUID()
    this.state = { language: this.state.language, mode, busy: mode !== 'original' }
    this.wc.mainFrame.send('translation:command', {
      token: this.token, mode, target: translationTarget(settings), selection: settings.selection
    } satisfies TranslationCommand)
    this.update()
    return true
  }

  selection(text: string, x: number, y: number) {
    if (this.state && this.available()) this.wc.mainFrame.send('translation:selection', this.token, text, x, y)
  }
}
