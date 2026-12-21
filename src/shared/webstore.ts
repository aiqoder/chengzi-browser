export const storePattern = /^[a-p]{32}$/

export function isWebStore(url: URL) {
  return url.protocol === 'https:' && !url.username && !url.password && (url.origin === 'https://chromewebstore.google.com' ||
    (url.origin === 'https://chrome.google.com' && url.pathname.startsWith('/webstore/')))
}

// The toolbar, in-page control and download service must agree on the exact item.
export function storeDetailId(raw: string) {
  const url = URL.parse(raw)
  if (!url || !isWebStore(url)) return
  const path = url.origin === 'https://chrome.google.com' ? url.pathname.slice('/webstore'.length) : url.pathname
  return /^\/detail\/(?:[^/]+\/)?([a-p]{32})\/?$/.exec(path)?.[1]
}

export interface StoreState {
  id?: string
  installed: boolean
  busy: boolean
}
