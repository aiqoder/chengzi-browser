import { localFile } from './addresses'

/** 仅本地 HTML 和本机开发服务器可改源码，其他网站只改当前文档。 */
export function editMode(url: string): 'source' | 'temporary' | undefined {
  const parsed = URL.parse(url)
  if (!parsed || parsed.username || parsed.password) return
  if (parsed.protocol === 'file:') {
    if (localFile(url) && /\.x?html?$/i.test(parsed.pathname)) return 'source'
    return
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return
  return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' ? 'source' : 'temporary'
}

/** 本轮编辑的定位线索，随草稿暂存，不写入会话历史。 */
export interface EditBlock {
  tabId: string
  documentId: string
  selectionId?: string
  url: string
  selector: string
  text: string
  source: string
  children: string[]
}
