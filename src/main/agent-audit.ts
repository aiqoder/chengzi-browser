export interface AuditFinding {
  category: string
  id: string
  title: string
  severity: 'error' | 'warn' | 'info'
  detail: string
  nodes: string[]
}

/**
 * A lightweight, dependency-free page audit that mirrors what
 * chrome-devtools-mcp's lighthouse_audit reports for accessibility, SEO,
 * best practices and agentic browsing. Performance is covered by `trace`
 * instead, which gives real timings rather than a synthetic score.
 *
 * Runs inside the page's isolated world, so it must stay self-contained.
 */
export function auditPage(options: {
  categories: string[]
  maxNodes: number
}): { categories: string[]; scores: Record<string, number>; findings: AuditFinding[]; counts: Record<string, number> } {
  const findings: AuditFinding[] = []
  const counts: Record<string, number> = Object.create(null)
  const add = (category: string, id: string, title: string, severity: AuditFinding['severity'], detail: string, nodes: string[] = []) => {
    findings.push({ category, id, title, severity, detail, nodes: nodes.slice(0, options.maxNodes) })
    counts[category] = (counts[category] ?? 0) + 1
  }
  const describe = (el: Element) => {
    const id = el.id ? `#${el.id}` : ''
    const cls = el.classList.length ? `.${Array.from(el.classList).slice(0, 2).join('.')}` : ''
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)
    return `<${el.localName}${id}${cls}>${text ? ` "${text}"` : ''}`
  }
  const visible = (el: Element) => {
    if (!(el instanceof HTMLElement)) return false
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
    const box = el.getBoundingClientRect()
    return box.width > 0 && box.height > 0
  }
  const all = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector))
  const wanted = new Set(options.categories)

  // ---------- accessibility ----------
  if (wanted.has('accessibility') || wanted.has('all')) {
    const nameless = all('button,a[href],input:not([type=hidden]),select,textarea,[role=button],[role=link]')
      .filter(el => visible(el))
      .filter(el => {
        const labelled = (el as HTMLInputElement).labels?.[0]?.innerText?.trim() ||
          el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') ||
          el.getAttribute('title') || el.getAttribute('alt') ||
          (el as HTMLInputElement).placeholder || (el as HTMLInputElement).value ||
          (el.innerText ?? '').trim() ||
          (el.querySelector('img[alt]') as HTMLImageElement | null)?.alt
        return !labelled
      })
    if (nameless.length) {
      add('accessibility', 'control-name', '可交互控件缺少可访问名称', 'error',
        `${nameless.length} 个控件没有文本、aria-label 或关联 label，屏幕阅读器无法读出`, nameless.map(describe))
    }

    const images = all('img').filter(el => visible(el) && el.getAttribute('alt') === null)
    if (images.length) {
      add('accessibility', 'image-alt', '图片缺少 alt 属性', 'error',
        `${images.length} 张可见图片没有 alt`, images.map(describe))
    }

    const headings = all('h1,h2,h3,h4,h5,h6')
    if (!headings.length) {
      add('accessibility', 'heading-order', '页面没有标题层级', 'warn', '缺少 h1–h6，结构对辅助技术不可读')
    } else {
      const levels = headings.map(el => Number(el.localName.slice(1)))
      const jumps: string[] = []
      for (let i = 1; i < levels.length; i++) {
        if (levels[i] - levels[i - 1] > 1) jumps.push(`h${levels[i - 1]} → h${levels[i]}：${describe(headings[i])}`)
      }
      if (jumps.length) {
        add('accessibility', 'heading-order', '标题层级跳跃', 'warn',
          `${jumps.length} 处层级跳级`, jumps)
      }
    }

    const dupIds = Object.entries(all('[id]').reduce((acc: Record<string, number>, el) => {
      acc[el.id] = (acc[el.id] ?? 0) + 1
      return acc
    }, {})).filter(([, count]) => count > 1).map(([id]) => `#${id}`)
    if (dupIds.length) {
      add('accessibility', 'duplicate-id', 'id 重复', 'warn', `${dupIds.length} 个 id 在页面中出现多次`, dupIds)
    }

    const lowContrast: string[] = []
    for (const el of all('p,span,a,li,button,h1,h2,h3,h4,h5,h6,label,td,th').slice(0, 1200)) {
      if (!visible(el)) continue
      const text = (el.innerText ?? '').trim()
      if (!text) continue
      const style = getComputedStyle(el)
      const size = parseFloat(style.fontSize)
      const bold = Number(style.fontWeight) >= 700
      const parse = (value: string) => {
        const match = value.match(/rgba?\(([^)]+)\)/)
        if (!match) return null
        const parts = match[1].split(',').map(item => parseFloat(item))
        return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 }
      }
      const foreground = parse(style.color)
      let background = parse(style.backgroundColor)
      let node: Element | null = el
      while ((!background || background.a === 0) && node) {
        const parent: Element | null = node.parentElement
        background = parent ? parse(getComputedStyle(parent).backgroundColor) : null
        node = parent
      }
      if (!foreground || !background || background.a === 0) continue
      const channel = (value: number) => {
        const ratio = value / 255
        return ratio <= 0.03928 ? ratio / 12.92 : ((ratio + 0.055) / 1.055) ** 2.4
      }
      const luminance = (color: { r: number; g: number; b: number }) =>
        0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b)
      const light = Math.max(luminance(foreground), luminance(background))
      const dark = Math.min(luminance(foreground), luminance(background))
      const ratio = (light + 0.05) / (dark + 0.05)
      const threshold = size >= 24 || (size >= 18.66 && bold) ? 3 : 4.5
      if (ratio < threshold) {
        lowContrast.push(`${describe(el)} 对比度 ${ratio.toFixed(2)}:1（需要 ${threshold}:1）`)
      }
    }
    if (lowContrast.length) {
      add('accessibility', 'color-contrast', '文本对比度不足', 'error',
        `${lowContrast.length} 处文字与背景对比度低于 WCAG AA`, lowContrast)
    }

    const lang = document.documentElement.getAttribute('lang')
    if (!lang) add('accessibility', 'html-lang', '缺少 lang 属性', 'warn', '<html> 没有 lang，朗读语言无法确定')
    const viewportMeta = document.querySelector('meta[name=viewport]')
    if (viewportMeta && /user-scalable=no|maximum-scale=1(?:\.0)?\b/.test(viewportMeta.getAttribute('content') ?? '')) {
      add('accessibility', 'zoom-disabled', '禁止了页面缩放', 'warn', 'viewport 设置了 user-scalable=no 或 maximum-scale=1')
    }
    const smallTargets = all('a[href],button,[role=button],input[type=checkbox],input[type=radio]')
      .filter(el => visible(el))
      .filter(el => {
        const box = el.getBoundingClientRect()
        return box.width < 24 || box.height < 24
      })
    if (smallTargets.length) {
      add('accessibility', 'tap-target', '点击目标过小', 'warn',
        `${smallTargets.length} 个可点区域小于 24×24 CSS 像素`, smallTargets.map(describe))
    }
  }

  // ---------- seo ----------
  if (wanted.has('seo') || wanted.has('all')) {
    const title = document.title.trim()
    if (!title) add('seo', 'document-title', '缺少页面标题', 'error', '<title> 为空')
    else if (title.length < 10) add('seo', 'document-title', '页面标题过短', 'warn', `标题只有 ${title.length} 个字符`)
    else if (title.length > 70) add('seo', 'document-title', '页面标题过长', 'warn', `标题 ${title.length} 个字符，搜索结果会被截断`)

    const description = document.querySelector('meta[name=description]')?.getAttribute('content')?.trim()
    if (!description) add('seo', 'meta-description', '缺少 meta description', 'warn', '没有 meta[name=description]')
    else if (description.length < 50) add('seo', 'meta-description', 'meta description 过短', 'info', `${description.length} 个字符`)
    else if (description.length > 300) add('seo', 'meta-description', 'meta description 过长', 'info', `${description.length} 个字符`)

    const h1 = all('h1')
    if (!h1.length) add('seo', 'h1', '缺少 h1', 'warn', '页面没有 h1')
    else if (h1.length > 1) add('seo', 'h1', 'h1 不止一个', 'info', `发现 ${h1.length} 个 h1`, h1.map(describe))

    const canonical = document.querySelector('link[rel=canonical]')
    if (!canonical) add('seo', 'canonical', '缺少 canonical', 'info', '没有 link[rel=canonical]')
    const robots = document.querySelector('meta[name=robots]')?.getAttribute('content') ?? ''
    if (/noindex/i.test(robots)) add('seo', 'robots', '页面被标记为 noindex', 'warn', `meta robots = ${robots}`)
    const links = all('a[href]').filter(el => visible(el))
    if (links.length < 2) add('seo', 'crawlable-links', '可抓取链接过少', 'warn', `只有 ${links.length} 个可见链接`)
    const vague = links.filter(el => /^(?:点击|这里|更多|详情|click|here|more|read more|learn more)$/i.test((el.innerText ?? '').trim()))
    if (vague.length) {
      add('seo', 'link-text', '链接文字缺乏描述性', 'info',
        `${vague.length} 个链接只写了「点击/这里/更多」`, vague.map(describe))
    }
  }

  // ---------- best-practices ----------
  if (wanted.has('best-practices') || wanted.has('all')) {
    if (location.protocol === 'http:') {
      add('best-practices', 'https', '页面不是 HTTPS', 'error', '明文 HTTP 传输，内容可被中间人篡改')
    }
    const mixed = all('img,script,link[rel=stylesheet],iframe,source,video,audio')
      .map(el => (el as HTMLImageElement).src || el.getAttribute('href') || (el as HTMLSourceElement).src || '')
      .filter(url => url.startsWith('http://'))
    if (mixed.length) {
      add('best-practices', 'mixed-content', '混合内容', 'error',
        `${mixed.length} 个子资源走 HTTP`, mixed.slice(0, 20))
    }
    const images = all('img').filter(el => visible(el) && !(el as HTMLImageElement).complete)
    if (images.length) {
      add('best-practices', 'image-broken', '图片未加载完成或已损坏', 'warn',
        `${images.length} 张图片没有加载成功`, images.map(describe))
    }
    const passwords = all('input[type=password]')
    if (passwords.length && location.protocol === 'http:') {
      add('best-practices', 'password-http', '密码字段出现在非加密页面', 'error',
        `${passwords.length} 个密码输入框`, passwords.map(describe))
    }
    const inlineHandlers = all('[onclick],[onload],[onerror],[onmouseover]')
    if (inlineHandlers.length) {
      add('best-practices', 'inline-handler', '使用了内联事件处理器', 'info',
        `${inlineHandlers.length} 处内联 on* 属性，不利于 CSP`, inlineHandlers.map(describe))
    }
    const deprecated = all('font,center,marquee,blink,frame,frameset')
    if (deprecated.length) {
      add('best-practices', 'deprecated-tag', '使用了废弃标签', 'info', `${deprecated.length} 处`, deprecated.map(describe))
    }
    const noopener = all('a[target=_blank]').filter(el => !(el.getAttribute('rel') ?? '').includes('noopener'))
    if (noopener.length) {
      add('best-practices', 'target-blank', 'target=_blank 缺少 rel=noopener', 'warn',
        `${noopener.length} 个链接`, noopener.map(describe))
    }
    const unsafeForms = all('form').filter(el => el.getAttribute('action')?.startsWith('http://'))
    if (unsafeForms.length) {
      add('best-practices', 'form-http', '表单提交到明文 HTTP', 'error',
        `${unsafeForms.length} 个表单`, unsafeForms.map(describe))
    }
  }

  // ---------- agentic browsing ----------
  if (wanted.has('agentic') || wanted.has('all')) {
    const fields = all('input:not([type=hidden]),select,textarea')
    const unnamed = fields.filter(el => {
      const named = (el as HTMLInputElement).labels?.[0]?.innerText?.trim() ||
        el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') ||
        el.getAttribute('placeholder') || el.getAttribute('name') || el.id
      return !named
    })
    if (unnamed.length) {
      add('agentic', 'unnamed-field', '表单字段缺少可识别标识', 'warn',
        `${unnamed.length} 个字段没有 label、name、id 或 placeholder，自动化难以定位`, unnamed.map(describe))
    }
    const frameworkHints: string[] = []
    if ((window as any).React || document.querySelector('[data-reactroot],[data-reactid]')) frameworkHints.push('React')
    if ((window as any).Vue || document.querySelector('[data-v-app],[data-vue]')) frameworkHints.push('Vue')
    if ((window as any).angular || document.querySelector('[ng-version]')) frameworkHints.push('Angular')
    const shadowHosts = all('*').filter(el => el.shadowRoot).length
    const iframes = document.querySelectorAll('iframe').length
    add('agentic', 'page-shape', '页面形态摘要', 'info', [
      `框架：${frameworkHints.join('、') || '未识别'}`,
      `阴影根：${shadowHosts} 个`,
      `iframe：${iframes} 个`,
      `可交互控件：${all('a[href],button,input,select,textarea,[role=button],[role=link]').filter(visible).length} 个`,
      `滚动高度：${document.documentElement.scrollHeight}px`,
      `DOM 节点：${document.querySelectorAll('*').length} 个`
    ].join(' · '))
    if (shadowHosts) {
      add('agentic', 'shadow-dom', '存在阴影 DOM', 'info',
        `${shadowHosts} 个宿主，普通选择器看不到内部节点；需要逐层取 shadowRoot`)
    }
    if (iframes) {
      add('agentic', 'iframes', '存在 iframe', 'info',
        `${iframes} 个 iframe，主文档的 snapshot 不包含其内容`)
    }
    const blocking = all('[aria-modal=true],[role=dialog]').filter(visible)
    if (blocking.length) {
      add('agentic', 'modal-open', '页面有模态层', 'warn',
        `${blocking.length} 个模态对话框正在显示，可能拦截操作`, blocking.map(describe))
    }
    const autoplay = all('video[autoplay],audio[autoplay]').filter(visible)
    if (autoplay.length) {
      add('agentic', 'autoplay', '存在自动播放媒体', 'info', `${autoplay.length} 个`, autoplay.map(describe))
    }
    const infinite = all('[class*=infinite],[class*=load-more],[class*=lazy]').filter(visible)
    if (infinite.length) {
      add('agentic', 'lazy-load', '可能存在懒加载或无限滚动', 'info',
        `${infinite.length} 个候选容器，内容需要滚动后才出现`, infinite.map(describe))
    }
  }

  // ---------- score ----------
  const weight = { error: 12, warn: 5, info: 0 } as const
  const scores: Record<string, number> = {}
  for (const category of ['accessibility', 'seo', 'best-practices', 'agentic']) {
    if (!wanted.has(category) && !wanted.has('all')) continue
    const own = findings.filter(item => item.category === category)
    const penalty = own.reduce((sum, item) => sum + weight[item.severity], 0)
    scores[category] = Math.max(0, 100 - penalty)
  }
  return { categories: Array.from(wanted), scores, findings, counts }
}
