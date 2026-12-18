import { localFile } from './addresses'

/** 仅本地 HTML 和本机开发服务器可使用源码编辑模式。 */
export function isLocalProject(url: string) {
  const parsed = URL.parse(url)
  if (parsed?.protocol === 'file:') return !!localFile(url) && /\.x?html?$/i.test(parsed.pathname)
  return !!parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
    !parsed.username && !parsed.password &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
}

/** 本轮编辑的定位线索，随草稿暂存，不写入会话历史。 */
export interface EditBlock {
  tabId: string
  documentId: string
  url: string
  selector: string
  text: string
  source: string
  children: string[]
}
