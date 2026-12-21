import { ipcRenderer } from 'electron'
import { isWebStore, storeDetailId, type StoreState } from '../shared/webstore'

const notice = /^(?:切换(?:到|至)Chrome(?:即可|才能|以)安装扩展程序和主题(?:背景)?|切換(?:到|至)Chrome(?:即可|才能|以)安裝擴充功能和主題(?:背景)?|switchtochrometoinstallextensionsandthemes)[。.!！]?$/i
const guidance = '橙子支持安装部分 Chrome 扩展程序。打开扩展详情页，点击「添加到橙子」。暂不支持主题背景。'
const install = /^(?:添加(?:到|至)Chrome|添加到桌面|加到Chrome|新增至Chrome|addtochrome|addtodesktop)$/i
const download = /^(?:切换(?:到|至)Chrome|下载(?:Google)?Chrome|获取Chrome|切換(?:到|至)Chrome|下載Chrome|switchtochrome|downloadchrome|getchrome)$/i
const label = (element: Element) => (element.textContent || element.getAttribute('aria-label') || '').replace(/\s/g, '')

// Google renders its browser recommendation and its product controls asynchronously.
// Keep the page isolated: no page-visible API, no user-agent changes and no ID read from markup.
export function installWebStore() {
  if (!isWebStore(new URL(location.href))) return
  let state: StoreState = { busy: false, installed: false }
  let frame = 0
  let error = ''
  const host = document.createElement('span')
  const shadow = host.attachShadow({ mode: 'closed' })
  const button = document.createElement('button')
  const message = document.createElement('span')
  message.setAttribute('role', 'status')
  button.type = 'button'
  button.style.cssText = 'font:500 14px/20px system-ui,sans-serif;background:#0b57d0;color:white;border:0;border-radius:24px;padding:10px 24px;white-space:nowrap;cursor:pointer'
  message.style.cssText = 'display:block;max-width:320px;font:13px/1.5 system-ui,sans-serif;overflow-wrap:anywhere'
  shadow.append(button, message)
  button.addEventListener('click', async event => {
    event.stopPropagation()
    const id = state.id
    if (!event.isTrusted || !navigator.userActivation.isActive || state.busy || !id || id !== storeDetailId(location.href)) return
    error = ''
    button.disabled = true
    try {
      await ipcRenderer.invoke('store:activate', id)
    } catch (reason) {
      if (state.id === id) error = String(reason).split('Error: ').at(-1) || '操作失败，请重试'
    } finally { schedule() }
  })

  function adaptNotice(root: Node) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node: Node | null = root.nodeType === Node.TEXT_NODE ? root : walker.nextNode(); node; node = walker.nextNode()) {
      if (!/切换|切換|switch/i.test(node.nodeValue ?? '')) continue
      let element = node.parentElement
      if (!element || element.closest('script,style,textarea,noscript')) continue
      if (notice.test((node.nodeValue ?? '').replace(/\s/g, ''))) {
        node.nodeValue = guidance
        continue
      }
      for (let depth = 0; element && depth < 3; depth++, element = element.parentElement) {
        if (notice.test(label(element))) {
          element.textContent = guidance
          break
        }
      }
    }
  }

  function render() {
    frame = 0
    if (!document.body) return
    const id = storeDetailId(location.href)
    let anchor: HTMLElement | undefined
    for (const item of document.querySelectorAll<HTMLElement>('button,a[href],[role="button"]')) {
      const text = label(item)
      if (download.test(text)) item.style.setProperty('display', 'none', 'important')
      if (id && install.test(text)) anchor ??= item
    }
    if (!id || state.id !== id) {
      host.remove()
      return
    }
    button.disabled = state.busy
    button.textContent = state.busy ? '正在处理…' : state.installed ? '管理扩展' : '添加到橙子'
    button.style.opacity = state.busy ? '0.65' : '1'
    message.textContent = error
    const target = anchor ?? document.querySelector('h1')
    if (!target) return
    if (anchor) anchor.style.setProperty('display', 'none', 'important')
    host.style.cssText = anchor ? 'display:inline-block' : 'display:inline-block;margin:12px 0'
    if (target.nextSibling !== host) target.after(host)
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(render)
  }

  ipcRenderer.on('store:state', (_event, next: StoreState) => {
    if (state.id !== next.id || next.installed || next.busy) error = ''
    state = next
    schedule()
  })
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'characterData') adaptNotice(record.target)
      else for (const node of record.addedNodes) adaptNotice(node)
    }
    schedule()
  })
  function observe() {
    adaptNotice(document)
    observer.observe(document, { childList: true, subtree: true, characterData: true })
    schedule()
  }
  window.addEventListener('pagehide', () => {
    observer.disconnect()
    cancelAnimationFrame(frame)
    frame = 0
  })
  window.addEventListener('pageshow', event => { if (event.persisted) observe() })
  observe()
}
