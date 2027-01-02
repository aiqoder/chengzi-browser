import type { Site } from '../../../shared/types'

export function collectDomains(sites: Site[]) {
  const origins = new Map<string, Site>()
  for (const site of sites) {
    const parsed = URL.parse(site.url)
    if (!parsed || !/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password) continue
    const prior = origins.get(parsed.origin)
    if (!prior || site.time > prior.time) origins.set(parsed.origin, site)
  }
  return Array.from(origins, ([origin, site]) => {
    const { host, protocol, href } = new URL(origin)
    return { host, protocol, url: href, time: site.time, favicon: site.favicon }
  }).sort((a, b) => b.time - a.time)
}

export function matchDomains(domains: ReturnType<typeof collectDomains>, input: string) {
  const raw = input.toLowerCase()
  const scheme = raw.match(/^https?:\/\//)?.[0] ?? ''
  const prefix = raw.slice(scheme.length)
  if (!prefix || /[\s/?#@\\]/.test(prefix)) return []
  const matches = new Map<string, { title: string; text: string; url: string; favicon?: string; rank: number }>()
  for (const domain of domains) {
    if (scheme && scheme !== domain.protocol + '//') continue
    const host = domain.host
    const visible = host.startsWith(prefix) ? host : host.replace(/^www\./, '')
    if (!visible.startsWith(prefix)) continue
    const prior = matches.get(host)
    if (prior && domain.protocol !== 'https:') continue
    matches.set(host, {
      title: host, text: input + visible.slice(prefix.length), url: domain.url,
      favicon: domain.favicon, rank: host === prefix ? 2 : visible === prefix ? 1 : 0
    })
  }
  return [...matches.values()].sort((a, b) => b.rank - a.rank)
}
