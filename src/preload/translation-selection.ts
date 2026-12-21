// 只在真实划词后显示入口，点击或选择原生菜单项才向引擎发送文本。
export function selectionTranslator(translate: (text: string) => Promise<string>) {
  let enabled = false
  let popup: HTMLElement | undefined

  function close() {
    popup?.remove()
    popup = undefined
  }

  function show(text: string, x: number, y: number, immediate = false) {
    close()
    const host = document.createElement('div')
    popup = host
    host.translate = false
    host.dataset.chengziTranslation = ''
    host.style.cssText = 'all:initial!important;position:fixed!important;z-index:2147483647!important;color-scheme:light dark!important'
    const shadow = host.attachShadow({ mode: 'closed' })
    const box = document.createElement('div')
    box.style.cssText = 'font:14px/1.65 system-ui,sans-serif;background:light-dark(white,#25272b);color:light-dark(#25272b,#f4f4f4);border:1px solid #8884;border-radius:12px;box-shadow:0 4px 20px #0003;overflow:hidden'
    shadow.append(box)
    document.documentElement.append(host)
    function position() {
      const left = Math.max(6, Math.min(innerWidth - host.offsetWidth - 6, x - 16))
      const top = y + 10 + host.offsetHeight < innerHeight ? y + 10 : Math.max(6, y - host.offsetHeight - 24)
      host.style.setProperty('left', left + 'px', 'important')
      host.style.setProperty('top', top + 'px', 'important')
    }
    function button(label: string, click: () => void) {
      const element = document.createElement('button')
      element.textContent = label
      element.style.cssText = 'border:0;background:transparent;color:inherit;cursor:pointer;font:600 13px system-ui;padding:8px 13px'
      element.addEventListener('mousedown', event => event.preventDefault())
      element.addEventListener('click', event => { if (event.isTrusted) click() })
      box.append(element)
      return element
    }
    async function run() {
      box.replaceChildren()
      box.style.width = 'min(330px,90vw)'
      const dismiss = button('×', close)
      dismiss.style.cssFloat = 'right'
      dismiss.setAttribute('aria-label', '关闭译文')
      const title = document.createElement('strong')
      title.textContent = '划词翻译'
      title.style.cssText = 'display:block;font-size:12px;padding:10px 15px 0;color:light-dark(#a25110,#ffab65)'
      const body = document.createElement('div')
      body.style.cssText = 'padding:6px 15px 14px;white-space:pre-wrap;overflow-wrap:anywhere;max-height:40vh;overflow:auto;user-select:text'
      body.setAttribute('role', 'status')
      body.textContent = '正在翻译…'
      box.append(title, body)
      position()
      try { body.textContent = await translate(text) }
      catch (error) { body.textContent = (error as Error).message }
      if (popup === host) position()
    }
    if (immediate) void run()
    else {
      button('翻译', run)
      position()
    }
  }

  window.addEventListener('pointerdown', event => {
    if (event.isTrusted && event.target !== popup) close()
  }, true)
  window.addEventListener('mouseup', event => {
    if (!enabled || !event.isTrusted || event.button !== 0 || event.target === popup) return
    const selection = window.getSelection()
    if (!selection?.rangeCount || selection.isCollapsed || !selection.toString().trim()) return
    const range = selection.getRangeAt(0)
    const parent = range.commonAncestorContainer
    const element = parent instanceof Element ? parent : parent.parentElement
    if (element?.closest('input,textarea,[contenteditable],[role="textbox"]') ||
      document.activeElement?.matches('input,textarea')) return
    const rect = range.getBoundingClientRect()
    show(selection.toString().trim(), event.clientX, rect.bottom)
  }, true)
  window.addEventListener('keydown', event => { if (event.key === 'Escape') close() }, true)
  window.addEventListener('scroll', close)
  return { show, configure(value: boolean) { enabled = value; close() } }
}
