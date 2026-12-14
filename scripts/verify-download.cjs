/**
 * 验收 browser-fetch：启动一个本地 HTTP 服务，校验
 * 1) 请求带上了当前页的 Referer 与账号空间的 Cookie
 * 2) Range 分段并发真的发出去了
 * 3) 文件完整落盘、名字正确、不覆盖已有文件
 * 4) 403 与取消都有可读错误
 *
 * 用法：npm run verify:download（需要先在 Electron 里跑，Electron 的模块
 * 在纯 node 下不可用；构建脚本先把 TS 打成 CJS）。
 */
const { app, session } = require('electron')
const https = require('node:https')
const { execFileSync } = require('node:child_process')
const { mkdtemp, readFile, rm } = require('node:fs/promises')
const { mkdtempSync, readFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

async function main() {
  const log = (...args) => console.log('[verify]', ...args)
  const { fetchToFile } = require(join(process.cwd(), 'dist/verify/browser-fetch.cjs'))

  // 用 https 才能验到 Referer：Chromium 会把 https→http 的 referrer 裁掉
  const certs = mkdtempSync(join(tmpdir(), 'cz-cert-'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-keyout', join(certs, 'key.pem'), '-out', join(certs, 'cert.pem')],
    { stdio: 'ignore' })
  const tls = { key: readFileSync(join(certs, 'key.pem')), cert: readFileSync(join(certs, 'cert.pem')) }

  // 超过 4 MiB 才会走 Range 分段，这里造 10 MiB
  const body = Buffer.from(Array.from({ length: 10 * 1024 * 1024 }, (_, i) => i % 251))
  const seen = []
  const server = https.createServer(tls, (req, res) => {
    seen.push({
      url: req.url, referer: req.headers.referer, cookie: req.headers.cookie, range: req.headers.range
    })
    if (req.url === '/denied') {
      res.writeHead(403, { 'content-type': 'text/plain' })
      res.end('forbidden')
      return
    }
    const total = body.length
    const range = /bytes=(\d+)-(\d+)?/.exec(req.headers.range ?? '')
    if (range) {
      const start = Number(range[1])
      const end = range[2] ? Number(range[2]) : total - 1
      res.writeHead(206, {
        'content-type': 'video/mp4', 'accept-ranges': 'bytes',
        'content-range': `bytes ${start}-${end}/${total}`, 'content-length': end - start + 1
      })
      res.end(body.subarray(start, end + 1))
      return
    }
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': total })
    res.end(body)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `https://127.0.0.1:${server.address().port}`
  const ses = session.fromPartition('persist:verify-download')
  ses.setCertificateVerifyProc((_request, callback) => callback(0))
  await ses.cookies.set({ url: base, name: 'sid', value: 'secret' })

  const dir = await mkdtemp(join(tmpdir(), 'cz-download-'))
  const results = {}
  try {
    log('start')
    const saved = await fetchToFile(ses, {
      url: `${base}/v.mp4`, referer: 'https://www.bilibili.com/video/BV1', directory: dir,
      connections: 4, signal: new AbortController().signal
    })
    log('saved', saved.path, 'connections', saved.connections, 'total', saved.total)
    results.saved = { name: saved.name, bytes: saved.bytes, total: saved.total, connections: saved.connections }
    results.match = (await readFile(saved.path)).equals(body)
    results.referers = [...new Set(seen.map(item => item.referer))]
    results.cookies = [...new Set(seen.map(item => item.cookie))]
    results.ranges = seen.filter(item => item.range).length
    results.distinctRanges = [...new Set(seen.map(item => item.range).filter(Boolean))]

    // 同目录重复下载不会覆盖已有文件
    const again = await fetchToFile(ses, {
      url: `${base}/v.mp4`, referer: 'https://www.bilibili.com/video/BV1', directory: dir,
      connections: 1, signal: new AbortController().signal
    })
    results.second = again.name

    try {
      await fetchToFile(ses, {
        url: `${base}/denied`, directory: dir, connections: 1, signal: new AbortController().signal
      })
      results.denied = 'no error'
    } catch (error) { results.denied = error.message }

    const controller = new AbortController()
    controller.abort()
    try {
      await fetchToFile(ses, {
        url: `${base}/v.mp4`, directory: dir, connections: 1, signal: controller.signal
      })
      results.aborted = 'no error'
    } catch (error) { results.aborted = error.message }
  } finally {
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
  console.log(JSON.stringify(results, null, 2))
  app.exit(0)
}

app.whenReady().then(main).catch(error => {
  console.error(error)
  app.exit(1)
})
