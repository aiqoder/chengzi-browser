/** 只在网页会话中有效，不能把这些地址作为书签或下次启动的入口。 */
export function isTemporaryPage(url: string) {
  return /^(?:about:blank(?:[?#]|$)|blob:|data:)/i.test(url)
}

/** Only local volumes. A network share must never be contacted by parsing a path. */
export function localFile(raw: string): string | undefined {
  if (!raw || raw.length > 32768 || raw.includes('\0')) return
  let url: URL | null
  if (/^file:\//i.test(raw)) url = URL.parse(raw)
  else if (/^\/(?!\/)|^[a-z]:[\\/]/i.test(raw)) {
    url = new URL('file:///')
    const path = /^[a-z]:/i.test(raw) ? raw.replaceAll('\\', '/') : raw
    url.pathname = path.replaceAll('%', '%25').replaceAll('\\', '%5C')
  } else return
  if (!url || url.hostname || !url.pathname.startsWith('/') || /^\/\/|%00|%2f/i.test(url.pathname)) return
  try { decodeURIComponent(url.pathname) } catch { return }
  if (url.href.length <= 32768) return url.href
}

export const mediaFile = /\.(?:mp4|m4v|mkv|mov|webm|avi|flv|wmv|mpg|mpeg|m2ts|ts|ogv|3gp|mp3|aac|m4a|flac|oga|ogg|opus|wav|aiff|wma|m3u8|mpd)$/i
export function droppedAddress(path: string) {
  const url = localFile(path)
  if (!url) return
  const name = new URL(url).pathname
  if (mediaFile.test(name)) return playerAddress(url)
  if (/\.(?:x?html?|pdf|txt|md|log|csv|json|xml|svg|css|js|mjs|png|jpe?g|jfif|gif|webp|avif|bmp|ico|apng|tiff?)$/i.test(name)) return url
}

export const playerHome = 'chengzi://mytv/'

export function playerAddress(source: string) {
  const file = localFile(source)
  const url = URL.parse(file ?? source)
  if (!url || url.username || url.password || (file ? !mediaFile.test(url.pathname) : !/^https?:$/.test(url.protocol))) return
  const result = playerHome + '?url=' + encodeURIComponent(url.href).replaceAll("'", '%27')
  if (result.length <= 32768) return result
}

// Accept encoded URLs as well as pasted links with their own query, plus signs and fragments.
export function parsePlayer(raw: string): string | undefined {
  const match = /^chengzi:\/\/mytv\/?(?:\?url=(.*))?$/i.exec(raw)
  if (!match) return
  if (!match[1]) return playerHome
  const source = match[1]
  if (/^(?:https?:|file:|\/|[a-z]:[\\/])/i.test(source)) return playerAddress(source)
  try { return playerAddress(decodeURIComponent(source)) } catch { return }
}

export function canAssist(url: string) {
  return /^https?:\/\//i.test(url) || !!parsePlayer(url) || !!localFile(url)
}
