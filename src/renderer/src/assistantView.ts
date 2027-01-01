import { onUnmounted } from 'vue'

// 同源窗口由主进程托管在 WebContentsView 内。保留同一棵 Vue 组件树和会话状态。
export function useAssistantView() {
  const child = window.open('about:blank', 'chengzi-assistant')
  if (!child) return null
  const doc = child.document
  doc.documentElement.lang = document.documentElement.lang
  doc.body.style.margin = '0'
  doc.documentElement.style.background = 'transparent'
  doc.body.style.background = 'transparent'
  for (const style of document.head.querySelectorAll('style, link[rel="stylesheet"]')) {
    doc.head.appendChild(style.cloneNode(true))
  }
  function theme() {
    const root = document.documentElement
    doc.documentElement.dataset.theme = root.dataset.theme
    doc.documentElement.style.colorScheme = root.style.colorScheme
  }
  theme()
  const observer = new MutationObserver(theme)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] })
  onUnmounted(() => observer.disconnect())
  return doc.body
}
