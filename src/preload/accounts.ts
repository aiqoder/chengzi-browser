// 独立的沙箱 preload，不向网页暴露应用窗口的 bridge。
import { ipcRenderer, webUtils } from 'electron'
import { installTranslation } from './translation'
import { installWebStore } from './webstore'
import { accountTypes, loginAction, loginFields, otherAction, type LoginFields } from './login-form'

function setValue(input: HTMLInputElement, value: string) {
  // 隔离世界的原生 setter 配合 input/change，让受控表单也收到更新。
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function install() {
  let edited: HTMLInputElement | undefined
  let typedPassword: HTMLInputElement | undefined
  let contextPassword: HTMLInputElement | undefined
  let filled: Required<LoginFields> | undefined
  let pending: (LoginFields & { target: HTMLInputElement; previous: string }) | undefined
  let request = 0
  let interaction = 0

  // 原生菜单只记下右键点击的控件。用户选中「记住密码」后才重新检查并读取表单。
  window.addEventListener('contextmenu', event => {
    if (!event.isTrusted) return
    const input = event.target
    contextPassword = input instanceof HTMLInputElement && input.type === 'password' ? input : undefined
  }, true)
  ipcRenderer.on('account:remember', (_, origin: string) => {
    const input = contextPassword
    contextPassword = undefined
    if (origin !== location.origin) return
    const pair = input && input.type === 'password' && input.isConnected ? loginFields(input, true) : undefined
    const name = pair?.account.value.trim()
    const secret = pair?.password?.value
    if (!name || name.length > 254 || !secret || secret.length > 4096) {
      ipcRenderer.send('account:submit', undefined, undefined, true)
      return
    }
    ipcRenderer.send('account:submit', name, secret, true)
  })

  function choose(target: HTMLInputElement, automatic: boolean) {
    if (document.activeElement !== target || !navigator.userActivation.isActive ||
        (target.type !== 'password' && !accountTypes.includes(target.type))) return
    const fields = loginFields(target)
    if (!fields) return
    const { account, password } = fields
    if (password?.value && (automatic || password !== filled?.password)) return
    const rect = target.getBoundingClientRect()
    pending = { target, account, password, previous: account.value }
    ipcRenderer.send('account:choose', ++request, Math.max(0, rect.left), Math.min(innerHeight, rect.bottom),
      !!password, automatic, account.value.trim().slice(0, 255))
  }

  ipcRenderer.on('account:fill', (_, id: number, origin: string, name: string, secret?: string) => {
    if (!pending || id !== request || origin !== location.origin) return
    const { target, account, password, previous } = pending
    pending = undefined
    if (document.activeElement !== target || account.value !== previous) return
    const fields = loginFields(account)
    if (fields?.account !== account || fields.password !== password || (password?.value && password !== filled?.password)) return
    edited = account
    if (password && filled?.password === password) {
      filled = undefined
      setValue(password, '')
    }
    if (account.value !== name) setValue(account, name)
    // 账号的 input/change 回调可能替换密码框、改类型或修改提交地址。
    if (secret && password && account.value === name && !password.value &&
        loginFields(account)?.password === password && document.activeElement === target) {
      filled = { account, password }
      typedPassword = undefined
      setValue(password, secret)
    }
  })

  function submit(form: HTMLFormElement | null, waitForPrevent?: Event, waitForExit = false) {
    const input = edited
    if (!input || input.form !== form || !navigator.userActivation.isActive) return
    const fields = loginFields(input, true)
    if (fields?.account !== input) return
    const { password } = fields
    const secret = password && (password === typedPassword || password === filled?.password)
      ? password.value : undefined
    const name = input.value.trim()
    if (!name || name.length > 254) return
    // 在 Vue 清空或卸载控件前读取，click、Enter 和 submit 只消费一次用户输入。
    const revision = interaction
    const send = () => {
      if (edited !== input || interaction !== revision) return
      edited = typedPassword = undefined
      ipcRenderer.send('account:submit', name, secret && secret.length <= 4096 ? secret : undefined)
    }
    if (waitForExit) {
      if (!password || !secret) return
      const url = location.href
      const expires = performance.now() + 2500
      const check = () => {
        if (edited !== input || interaction !== revision || document.hidden) return
        // Vue 切换明文显示或校验失败可能只重建密码框，不能算登录完成。
        if ((!input.isConnected && !password.isConnected) ||
            (location.href !== url && !password.checkVisibility())) return send()
        if (performance.now() < expires) setTimeout(check, 120)
      }
      setTimeout(check, 0)
      return
    }
    // 捕获阶段尚不知道 @click.prevent / @submit.prevent 是否阻止了默认 GET。
    if (waitForPrevent && form && !form.hasAttribute('method') && password?.name) {
      setTimeout(() => { if (waitForPrevent.defaultPrevented) send() }, 0)
    } else send()
  }

  window.addEventListener('input', event => {
    const input = event.target
    if (!event.isTrusted || !(input instanceof HTMLInputElement)) return
    pending = undefined
    interaction++
    // 修改自动填充的用户名时保留已填充的密码，与 Chrome 一致。
    if (input.type === 'password') {
      filled = undefined
      if (typedPassword === input) return
      typedPassword = input
      edited = loginFields(input, true)?.account
    } else if (input !== edited && loginFields(input, true)) edited = input
  }, true)
  window.addEventListener('submit', event => {
    if (!event.isTrusted || !(event.target instanceof HTMLFormElement)) return
    if (event.submitter && otherAction(event.submitter)) return
    submit(event.target, event)
  }, true)
  window.addEventListener('click', event => {
    if (!event.isTrusted || !(event.target instanceof Element)) return
    interaction++
    const target = event.target
    if (target instanceof HTMLInputElement && (accountTypes.includes(target.type) || target.type === 'password')) {
      choose(target, true)
      return
    }
    if (!edited || !navigator.userActivation.isActive) return
    const action = loginAction(target, edited, typedPassword)
    if (!action) return
    const { button } = action
    const native = (button instanceof HTMLButtonElement || button instanceof HTMLInputElement) &&
      (button.type === 'submit' || button.type === 'image') && button.form
    if (native && !native.noValidate && !button.formNoValidate && native.matches(':invalid')) return
    submit(edited.form, native ? event : undefined, action.waitForExit)
  }, true)
  window.addEventListener('keydown', event => {
    if (!event.isTrusted || event.isComposing || !(event.target instanceof HTMLInputElement)) return
    const input = event.target
    if (event.key === 'ArrowDown' && !event.ctrlKey && !event.metaKey) choose(input, false)
    if (event.key !== 'Enter' || event.repeat || !edited) return
    if (!input.form && (input === edited || input === typedPassword)) submit(null)
    else if (input.form && input === typedPassword && !input.form.matches(':invalid')) submit(input.form, event)
  }, true)
}

if (process.isMainFrame && /^https?:$/.test(location.protocol)) {
  install()
  installTranslation()
}

// 尊重网页自己处理的上传区域，只接管真实文件的默认拖放。
if (process.isMainFrame) {
  installWebStore()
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
