// 同一操作的文本可能分布在多个 span 中，也可能只有无障碍名称或组件属性。
function compact(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/[\s\p{Cf}\p{Pd}_'’·•]+/gu, '')
}

const login = /登录|登錄|登入|signin|login|ログイン|サインイン|로그인|iniciarsesi[oó]n|iniciarsess[aã]o|acceder|entrar|seconnecter|connexion|anmelden|einloggen|accedi|inloggen|войти|вход|تسجيلالدخول|เข้าสู่ระบบ|đăngnhập|masuk|girişyap|लॉगइन/
const notLogin = /注册|註冊|创建账号|重置|修改密码|找回密码|忘记密码|signup|register|reset|forgot|changepass|newpass|confirmpass|新規登録|회원가입|registrar|sinscrire|registrieren|регистрац/
const secondary = /取消|返回|关闭|關閉|切换|切換|显示|顯示|隐藏|隱藏|记住|验证码|二维码|忘記|退出|cancel|close|back|toggle|show|hide|eye|reveal|visibility|remember|captcha|sendcode|resend|logout|signout|キャンセル|취소|annuler|abbrechen|cancelar|отмена/
const identifier = /账号|帐号|账户|用户名|工号|邮箱|手机|电话|user|account|email|phone|mobile|identifier|login/i
const codes = /验证码|校验码|动态码|动态口令|短信码|密钥|otp|captcha|token|secret|pin\b|code|one-time|mfa|2fa|cc-|cvc|cvv/i
export const accountTypes = ['text', 'tel', 'email']

function editable(input: HTMLInputElement) {
  if (input.matches(':disabled') || input.readOnly || input.closest('[inert]') ||
      !input.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false
  const rect = input.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0
}

function hints(input: HTMLInputElement) {
  return [input.autocomplete, input.name, input.id, input.placeholder, input.getAttribute('aria-label'),
    input.labels?.[0]?.textContent].join(' ')
}

function scopeOf(input: HTMLInputElement | HTMLButtonElement): Document | Element {
  return input.form ?? input.closest('[role="form"],[role="dialog"],dialog') ?? document
}

function actionText(el: Element) {
  const refs = el.getAttribute('aria-labelledby')?.split(/\s+/).map(id => document.getElementById(id)?.textContent).join(' ')
  const text = el instanceof HTMLInputElement ? el.value : el.textContent
  return compact([text, el.getAttribute('aria-label'), refs, el.getAttribute('title'), el.id,
    el.getAttribute('name'), el.getAttribute('data-action'), el.getAttribute('data-testid'), el.getAttribute('class')].join(' '))
}

export function otherAction(el: Element) {
  const text = actionText(el)
  return notLogin.test(text) || secondary.test(text)
}

function accountField(input: HTMLInputElement) {
  if (!accountTypes.includes(input.type) || !editable(input)) return false
  const hint = hints(input)
  return !codes.test(hint) && !/密码|口令|pass|pwd|search|搜索/i.test(hint) &&
    !(input.maxLength > 0 && input.maxLength <= 8 && (input.type === 'tel' || input.inputMode === 'numeric'))
}

// 标签和 placeholder 不限语言。优先采用 autocomplete，再看账号提示，最后要求只有一个候选框。
function username(fields: HTMLInputElement[], password: HTMLInputElement) {
  const candidates = fields.filter(field => accountField(field) &&
    (field.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING))
  const explicit = candidates.filter(field => field.autocomplete.split(' ').includes('username'))
  const named = candidates.filter(field => field.type === 'email' || identifier.test(hints(field)))
  const choices = explicit.length ? explicit : named.length ? named : candidates
  return choices.length === 1 ? choices[0] : undefined
}

function safeSubmission(form: HTMLFormElement, password: HTMLInputElement, scripted: boolean) {
  function sameOrigin(action: string | null) {
    const url = URL.parse(action || location.href, document.baseURI)
    return url?.protocol === location.protocol && url.origin === location.origin
  }
  const method = form.getAttribute('method')
  if (!sameOrigin(form.getAttribute('action')) || (method !== null && method.toLowerCase() !== 'post')) return false
  // 无 method 的原生表单默认 GET。只给明确走 JS 的无 action 表单放行，避免密码出现在网址中。
  if (method === null && password.name && (form.hasAttribute('action') ||
      (!scripted && form.querySelector('button:not([type]),[type="submit"],[type="image"]')))) return false
  for (const button of document.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button[formaction],input[formaction],button[formmethod],input[formmethod]')) {
    if (button.form !== form) continue
    if (!sameOrigin(button.getAttribute('formaction')) ||
        (button.hasAttribute('formmethod') && button.getAttribute('formmethod')?.toLowerCase() !== 'post')) return false
  }
  return true
}

export type LoginFields = { account: HTMLInputElement; password?: HTMLInputElement }

export function loginFields(input: HTMLInputElement, scripted = false): LoginFields | undefined {
  if (!input.isConnected || (input.type !== 'password' && !accountField(input))) return
  const form = input.form
  const scope = scopeOf(input)
  const fields = Array.from(scope.querySelectorAll('input')).filter(field => scopeOf(field) === scope)
  const passwords = fields.filter(field => field.type === 'password')
  if (!passwords.length && accountOnly(input, scope)) return { account: input }
  if (passwords.length !== 1) return
  const password = passwords[0]
  const hint = hints(password)
  if (!editable(password) || codes.test(hint) || notLogin.test(compact(hint)) ||
      password.autocomplete.includes('new-password')) return
  if (form && !safeSubmission(form, password, scripted)) return
  const submit = Array.from(scope.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
    'button[type="submit"],input[type="submit"],button:not([type])'
  )).find(button => scopeOf(button) === scope && button.checkVisibility())
  const context = [location.pathname, location.hash.split('?')[0], form?.id, form?.getAttribute('action')].join(' ')
  if (notLogin.test(compact(context)) || (submit && notLogin.test(actionText(submit)))) return
  const account = username(fields, password)
  if (!account || (input !== account && input !== password)) return
  return { account, password }
}

function accountOnly(input: HTMLInputElement, scope: Element | Document) {
  // 分步登录和手机验证码登录没有密码框，需要额外的登录语义。
  if (input.autocomplete.split(' ').includes('username')) return true
  const hint = hints(input)
  const named = identifier.test(hint) || input.type === 'email'
  const phone = input.type === 'tel' && scope.querySelector('input[type=tel]') === input
  const context = [location.pathname, location.hash, input.form?.id, input.form?.name,
    input.form?.getAttribute('action'), input.form?.querySelector('button')?.textContent, hint].join(' ')
  return (named || phone) && login.test(compact(context))
}

const controls = 'button,input[type=submit],input[type=button],input[type=image],[role=button]'
const blocked = ':disabled,[aria-disabled=true],[inert],label,select,textarea,[role=checkbox],[role=switch],[aria-pressed],[type=reset]'

// Vue 的 @click 可以挂在普通 div 上。沿点击路径向上找操作节点，不能把整块表单的文字当成按钮名称。
export function loginAction(target: Element, account: HTMLInputElement, password?: HTMLInputElement) {
  if (target.closest(blocked)) return
  let scope = scopeOf(account)
  const native = target.closest<HTMLButtonElement | HTMLInputElement>('button,input')
  if (native && (!native.matches(controls) || (native.form && native.form !== account.form))) return
  // 组件库常把操作按钮放在表单外的弹窗页脚。仅接受同一容器中的唯一表单。
  if (account.form && !account.form.contains(target) && !native?.form) {
    const dialog = account.closest('dialog,[role=dialog]')
    const container = dialog ?? account.form.parentElement
    if (!password || password.form !== account.form || !container || container.matches('body,html') ||
        !container.contains(target) || target.closest('form,[role=form]') ||
        target.closest('dialog,[role=dialog]') !== dialog || container.querySelectorAll('form').length !== 1) return
    scope = container
  }
  if (!account.form && target.closest('form,[role=form],[role=dialog],dialog') !== account.closest('[role=form],[role=dialog],dialog')) return
  const semantic = target.closest(controls + ',a')
  let action: Element | undefined
  for (let el: Element | null = semantic ?? target; el && el !== scope; el = el.parentElement) {
    if (el.matches('body,html,form') || el.querySelector('input,textarea,select')) break
    const text = actionText(el)
    if (notLogin.test(text) || secondary.test(text)) return
    if (login.test(text)) return { button: el }
    if (!action && (semantic || el.matches('[tabindex],[onclick]') || /btn|button|submit|primary/.test(text) ||
        getComputedStyle(el).cursor === 'pointer')) action = el
    if (semantic) break
  }
  // 未知语言或纯图标操作仅限密码之后的主操作。排除链接及密码框内部的辅助按钮。
  const button = action ?? target
  if (!password || !password.value || button.matches('a') ||
      !(password.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING)) return
  if (native?.type === 'submit' || /primary|submit/.test(actionText(button))) return { button }
  if (button.parentElement?.contains(password) && !button.parentElement.contains(account)) return
  let group = password.parentElement
  while (group && (!group.contains(account) || !group.contains(button))) group = group.parentElement
  if (!group || (group === document.body && !account.form && !button.matches(controls))) return
  const other = Array.from(group.querySelectorAll(controls)).some(el =>
    el !== button && !otherAction(el) && el.checkVisibility() &&
    (password.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING))
  if (action && !other) return { button }
  // 普通元素上可能只有框架注册的事件，没有任何可识别的文字或属性。
  // 点击本身不足以认定登录，还要看到当前登录区域退出。
  if (button.matches('div,span,strong,b,i,svg,path') && !button.querySelector('input,textarea,select')) {
    return { button, waitForExit: true }
  }
}
