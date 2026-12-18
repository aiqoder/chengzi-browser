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

export const MAX_EDIT_REGIONS = 8

export interface RegionId {
  number: number
  selectionId: string
}

export interface EditRegion extends RegionId {
  selector: string
  text: string
  source: string
  children: string[]
}

/** 同一文档的一组平级选区。编号只用于本轮提问，定位资料不写入会话历史。 */
export interface EditSelection {
  tabId: string
  documentId: string
  url: string
  regions: EditRegion[]
}
