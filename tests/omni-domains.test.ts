// node --import jiti/register --test tests/omni-domains.test.ts
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { collectDomains, matchDomains } from '../src/renderer/src/lib/omniDomains.ts'

const domains = collectDomains([
  'https://github.com/user/repo?tab=readme',
  'https://github.com/another',
  'https://www.github.com/path',
  'https://github.com.cn/login',
  'http://github.com/old',
  'https://www.example.org/path',
  'http://localhost:5173/app',
  'https://user:password@private.example.com/',
  'file:///tmp/example',
  'chengzi://settings'
].map((url, time) => ({ url, time, title: 'example' })))

test('同域名的多条路径合并成首页，完整匹配优先，默认优先 HTTPS', () => {
  const matches = matchDomains(domains, 'github.com')
  assert.deepEqual(matches.map(m => m.url), [
    'https://github.com/', 'https://www.github.com/', 'https://github.com.cn/'
  ])
  assert.equal(matchDomains(domains, 'http://git')[0].url, 'http://github.com/')
})

test('保留已输入的大小写、协议和端口，可省略 www', () => {
  const [match] = matchDomains(domains, 'Exa')
  assert.equal(match.text, 'Example.org')
  assert.equal(match.title, 'www.example.org')
  assert.equal(match.url, 'https://www.example.org/')
  assert.equal(matchDomains(domains, 'https://www.ex')[0].text, 'https://www.example.org')
  assert.equal(matchDomains(domains, 'localhost:5')[0].text, 'localhost:5173')
})

test('不根据标题、路径、非网页地址或带凭据的网址补全', () => {
  for (const value of ['', 'https://', 'github.com/u', 'tab', 'github 项目', 'private', 'settings', 'tmp', 'http://exa']) {
    assert.deepEqual(matchDomains(domains, value), [], value)
  }
})
