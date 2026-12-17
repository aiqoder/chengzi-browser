/** 只允许浏览器已解析的本机 HTTP(S) 页面，排除源码页、子域和带凭据的地址。 */
export function isLocalProject(url: string) {
  const parsed = URL.parse(url)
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
