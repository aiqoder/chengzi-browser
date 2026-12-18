import { ipcRenderer, webUtils } from 'electron'

// 独立的沙箱 preload，不向网页暴露应用窗口的 bridge。
const login = /登录|登錄|登入|sign[\s_-]*in|log[\s_-]*in/i
const identifier = /账号|帐号|账户|用户名|工号|邮箱|手机|电话|user|account|email|phone|mobile|identifier|login/i
const sensitive = /密码|口令|验证码|校验码|动态码|短信码|密钥|pass|pwd|otp|captcha|token|secret|pin\b|code|one-time|cc-|cvc|cvv|search|搜索/i
const accountTypes = ['text', 'tel', 'email']

function eligible(input: HTMLInputElement) {
  if (!accountTypes.includes(input.type) || input.disabled || input.readOnly ||
      !input.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false
  const hints = [input.autocomplete, input.name, input.id, input.placeholder, input.getAttribute('aria-label'),
    input.labels?.[0]?.textContent].join(' ')
  if (sensitive.test(hints) || (input.maxLength > 0 && input.maxLength <= 8 &&
      (input.type === 'tel' || input.inputMode === 'numeric'))) return false
  const scope = input.form ?? input.closest('[role="form"],[role="dialog"]') ?? document
  const passwords = Array.from(scope.querySelectorAll<HTMLInputElement>('input[type="password"]'))
    .filter(field => field.form === input.form && field.checkVisibility())
  if (passwords.length > 1 || passwords[0]?.autocomplete.includes('new-password')) return false
  if (input.autocomplete.split(' ').includes('username')) return true
  const named = identifier.test(hints) || input.type === 'email'
  if (passwords.length) {
    if (!(input.compareDocumentPosition(passwords[0]) & Node.DOCUMENT_POSITION_FOLLOWING)) return false
    if (named) return true
    // 无字段标注的简单登录表单，只接受密码前唯一的普通输入框。
    return input.form !== null && scope.querySelectorAll('input:not([type]),input[type=text],input[type=email],input[type=tel]').length === 1
  }
  // 分步登录和手机验证码登录没有密码框，需要额外的登录语义。
  const phone = input.type === 'tel' && scope.querySelector('input[type=tel]') === input
  return (named || phone) && login.test([location.pathname, location.hash, input.form?.id, input.form?.name,
    input.form?.getAttribute('action'), input.form?.querySelector('button')?.textContent, hints].join(' '))
}

function install() {
  let edited: HTMLInputElement | undefined
  let pending: HTMLInputElement | undefined
  let request = 0

  function choose(input: HTMLInputElement) {
    if (document.activeElement !== input || !eligible(input)) return
    const rect = input.getBoundingClientRect()
    pending = input
    ipcRenderer.send('account:choose', ++request, Math.max(0, rect.left), Math.min(innerHeight, rect.bottom))
  }

  ipcRenderer.on('account:fill', (_, id: number, name: string) => {
    const input = pending
    if (!input || id !== request || document.activeElement !== input || !eligible(input)) return
    pending = undefined
    edited = input
    // 隔离世界的原生 setter 配合 input/change，让受控表单也收到更新。
    input.value = name
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })

  function submit(form: HTMLFormElement | null) {
    const input = edited
    if (!input || input.form !== form || !navigator.userActivation.isActive || !eligible(input)) return
    edited = undefined
    const name = input.value.trim()
    if (name && name.length <= 254) ipcRenderer.send('account:submit', name)
  }

  window.addEventListener('input', event => {
    const input = event.target
    if (!event.isTrusted || !(input instanceof HTMLInputElement)) return
    pending = undefined
    if (edited !== input && eligible(input)) edited = input
  }, true)
  window.addEventListener('submit', event => {
    if (event.isTrusted && event.target instanceof HTMLFormElement) submit(event.target)
  }, true)
  window.addEventListener('click', event => {
    if (!event.isTrusted || !(event.target instanceof Element)) return
    const target = event.target
    if (target instanceof HTMLInputElement && accountTypes.includes(target.type)) {
      choose(target)
      return
    }
    // 兼容没有原生 submit 事件的单页登录表单。
    const button = target.closest('button,[role="button"],input[type="submit"],input[type="button"],a')
    if (!button || !edited) return
    if (button instanceof HTMLInputElement && !['submit', 'button'].includes(button.type)) return
    if ((button instanceof HTMLButtonElement || button instanceof HTMLInputElement) &&
        button.type === 'submit' && button.form && !button.form.noValidate && !button.formNoValidate &&
        button.form.matches(':invalid')) return
    const text = button instanceof HTMLInputElement ? button.value : button.textContent
    if (login.test(text ?? '')) submit(button.closest('form'))
  }, true)
  window.addEventListener('keydown', event => {
    if (!event.isTrusted || event.isComposing || !(event.target instanceof HTMLInputElement)) return
    if (event.key === 'ArrowDown' && !event.ctrlKey && !event.metaKey) choose(event.target)
    if (event.key === 'Enter' && !event.target.form && (event.target === edited || event.target.type === 'password')) {
      submit(null)
    }
  }, true)
}

if (process.isMainFrame && /^https?:$/.test(location.protocol)) install()

// 尊重网页自己处理的上传区域，只接管真实文件的默认拖放。
if (process.isMainFrame) {
  window.addEventListener('dragover', event => {
    if (event.dataTransfer?.types.includes('Files') && !(event.target instanceof HTMLInputElement)) event.preventDefault()
  })
  window.addEventListener('drop', event => {
    if (!event.isTrusted || event.defaultPrevented || event.target instanceof HTMLInputElement) return
    const files = Array.from(event.dataTransfer?.files ?? [])
    if (!files.length) return
    event.preventDefault()
    ipcRenderer.send('files:dropped', files.map(file => webUtils.getPathForFile(file)).filter(Boolean))
  })
  if (location.protocol === 'chengzi:') {
    window.addEventListener('change', event => {
      if (!event.isTrusted || !(event.target instanceof HTMLInputElement) || event.target.type !== 'file') return
      const file = event.target.files?.[0]
      if (file) ipcRenderer.send('files:dropped', [webUtils.getPathForFile(file)])
    })
  }
}
