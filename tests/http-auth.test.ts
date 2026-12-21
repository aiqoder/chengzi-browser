// node --experimental-strip-types --test tests/http-auth.test.ts
import { strict as assert } from 'node:assert'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import type { WebContents } from 'electron'
import { bindHttpAuth } from '../src/main/http-auth.ts'

const url = 'http://intranet.test:8080/login?private=1'
const navigation = { url, isMainFrame: true, isSameDocument: false }

function setup() {
  const wc = new EventEmitter()
  const replies: string[][] = []
  let allowed = true
  let shown = 0
  const auth = bindHttpAuth(wc as WebContents, () => allowed, () => shown++)
  wc.emit('did-start-navigation', navigation)
  function login(details = {}, info = {}) {
    let handled = false
    wc.emit('login', { preventDefault: () => { handled = true } },
      { url, isRequestForNavigation: true, firstAuthAttempt: true, ...details },
      { isProxy: false, scheme: 'ntlm', ...info }, (...args: string[]) => replies.push(args))
    assert.equal(handled, shown > 0)
    shown = 0
    return handled
  }
  return { wc, auth, login, replies, lock: () => { allowed = false } }
}

test('NTLM 登录只展示来源，凭据只交给对应的回调一次，失败后可重试或取消', () => {
  const { auth, login, replies } = setup()
  assert.ok(login())
  const { requestId } = auth.prompt!
  assert.deepEqual(auth.prompt, { requestId, origin: 'http://intranet.test:8080', scheme: 'NTLM', retry: false })
  const credentials = { username: 'DOMAIN\\user', password: ' test ' }
  auth.respond(requestId, credentials)
  auth.respond(requestId, credentials)
  assert.deepEqual(replies, [['DOMAIN\\user', ' test ']])
  const afterSubmit = auth.prompt
  assert.equal(afterSubmit, undefined)
  assert.ok(login({ firstAuthAttempt: false }))
  const retry = auth.prompt!
  assert.ok(retry.retry)
  auth.respond(requestId, credentials)
  auth.respond(retry.requestId)
  assert.deepEqual(replies, [['DOMAIN\\user', ' test '], []])
})

test('重定向使用新来源，代理、子资源、跨站框架和任务锁定期间均不弹窗', () => {
  const { wc, auth, login, lock } = setup()
  assert.equal(login({}, { isProxy: true }), false)
  assert.equal(login({ isRequestForNavigation: false }), false)
  const other = 'https://other.test/'
  wc.emit('did-start-navigation', { ...navigation, url: other, isMainFrame: false })
  assert.equal(login({ url: other }), false)
  wc.emit('did-redirect-navigation', { ...navigation, url: other })
  assert.equal(login(), false)
  assert.ok(login({ url: other }, { scheme: 'basic' }))
  assert.equal(auth.prompt?.origin, 'https://other.test')
  assert.equal(login({ url: other }), false)
  auth.cancel()
  lock()
  assert.equal(login({ url: other }), false)
})

test('切换文档、停止加载、关闭或被任务接管后无法提交旧凭据', () => {
  for (const event of ['did-start-navigation', 'did-stop-loading', 'destroyed', 'lock']) {
    const { wc, auth, login, lock, replies } = setup()
    assert.ok(login())
    const { requestId } = auth.prompt!
    if (event === 'lock') lock()
    else wc.emit(event, navigation)
    auth.respond(requestId, { username: 'user', password: 'test' })
    assert.deepEqual(replies, [[]])
    assert.equal(auth.prompt, undefined)
  }
})
