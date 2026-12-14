/**
 * 下载内置 ffmpeg / ffprobe 二进制到 resources/media/<平台>-<架构>/。
 *
 * 二进制不打进 git（单个 40–80 MB），只在构建前拉取。安装包通过
 * electron-builder 的 extraResources 把它们放进 resources/media。
 *
 * 用法：
 *   npm run media:fetch                  # 当前平台
 *   npm run media:fetch -- --all         # 发版用，四个平台
 *   npm run media:fetch -- --force       # 重新下载
 */
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const release = 'b6.1.1'
const source = `https://github.com/eugeneware/ffmpeg-static/releases/download/${release}`
const mirrors = [
  (url) => url,
  (url) => `https://ghfast.top/${url}`,
  (url) => `https://gh-proxy.com/${url}`
]

/** 目标三元组 → 下载用的后缀。名字与 ffmpeg-static 的发布资产一致。 */
const targets = {
  'darwin-arm64': { arch: 'arm64', os: 'darwin' },
  'darwin-x64': { arch: 'x64', os: 'darwin' },
  'linux-x64': { arch: 'x64', os: 'linux' },
  'win32-x64': { arch: 'x64', os: 'win32' }
}

/** ffmpeg-static 只发布了这些 ffprobe 资产，其余平台回退到只装 ffmpeg。 */
const probes = new Set(['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'linux-arm', 'win32-x64'])

const args = new Set(process.argv.slice(2))
const all = args.has('--all')
const force = args.has('--force')
// --platform=darwin --arch=x64 用于交叉打包（CI 在 arm64 runner 上出 x64 包）
const flag = (name) => [...args].find(arg => arg.startsWith(`--${name}=`))?.split('=')[1]
const platform = flag('platform') ?? process.platform
const arch = flag('arch') ?? process.arch
const current = `${platform}-${arch}`
const wanted = all ? Object.keys(targets) : [current].filter(key => targets[key])
if (!wanted.length) {
  console.error(`没有 ${current} 的内置二进制，请设置 CHENGZI_FFMPEG / CHENGZI_FFPROBE，或用 --all 只准备发版资源`)
  process.exit(1)
}

/** 记录每个文件的大小与 SHA-256，避免把损坏的下载打进安装包。 */
const manifestPath = join(root, 'resources/media/manifest.json')
const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : {}

/**
 * 下载一个文件。用「停滞超时」而不是总时长上限：只要还在收数据就继续，
 * 连续 stallMs 没有新字节才判定该镜像失败。大文件（80 MB+）在慢速链路上
 * 用固定总时长会被误杀，这正是 win32-x64 三个镜像全部失败的原因。
 */
async function download(url, stallMs = 30_000) {
  let last
  for (const mirror of mirrors) {
    const target = mirror(url)
    const controller = new AbortController()
    let timer
    const arm = () => {
      clearTimeout(timer)
      timer = setTimeout(() => controller.abort(new Error(`连续 ${stallMs / 1000} 秒没有数据`)), stallMs)
    }
    try {
      arm()
      const response = await fetch(target, { redirect: 'follow', signal: controller.signal })
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
      const chunks = []
      const reader = response.body.getReader()
      let received = 0
      let announced = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        arm()
        chunks.push(value)
        received += value.length
        // 每 20 MB 报一次进度，避免长时间无输出看起来像卡死
        if (received - announced > 20 * 1024 * 1024) {
          announced = received
          console.log(`  ${target.split('/')[2] || '直连'} … ${(received / 1024 / 1024).toFixed(0)} MB`)
        }
      }
      return Buffer.concat(chunks)
    } catch (error) {
      last = error
      console.warn(`  ${target} 失败：${error.cause?.message || error.message}`)
    } finally {
      clearTimeout(timer)
    }
  }
  throw last
}

async function fetchOne(target, name) {
  const suffix = name === 'ffprobe' ? 'ffprobe' : 'ffmpeg'
  const asset = `${suffix}-${target}.gz`
  const dir = join(root, 'resources/media', target)
  const file = join(dir, name)
  const expected = manifest[`${target}/${name}`]
  if (!force && existsSync(file) && expected) {
    const hash = createHash('sha256').update(readFileSync(file)).digest('hex')
    if (hash === expected.sha256) {
      console.log(`${target}/${name} 已存在`)
      return
    }
  }
  mkdirSync(dir, { recursive: true })
  console.log(`下载 ${asset}…`)
  const compressed = await download(`${source}/${asset}`)
  const binary = gunzipSync(compressed)
  const sha256 = createHash('sha256').update(binary).digest('hex')
  const temp = `${file}.tmp`
  writeFileSync(temp, binary, { mode: 0o755 })
  chmodSync(temp, 0o755)
  renameSync(temp, file)
  manifest[`${target}/${name}`] = { bytes: binary.length, sha256, release }
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
  console.log(`${target}/${name} 完成 · ${(binary.length / 1024 / 1024).toFixed(1)} MB`)
}

const failed = []
for (const target of wanted) {
  const names = target.startsWith('win32') ? ['ffmpeg.exe', 'ffprobe.exe'] : ['ffmpeg', 'ffprobe']
  for (const name of names) {
    if (name.startsWith('ffprobe') && !probes.has(target)) {
      console.warn(`${target} 没有官方 ffprobe 资产，跳过；probe 会退回用 ffmpeg 解析`)
      continue
    }
    // 单个文件失败不能中断其余平台：CI 上要一次拿到全部四个平台
    try {
      await fetchOne(target, name)
    } catch (error) {
      failed.push(`${target}/${name}`)
      console.error(`${target}/${name} 下载失败：${error.cause?.message || error.message}`)
    }
  }
}
// 校验清单里每个文件都存在，避免发版时漏带
for (const key of Object.keys(manifest)) {
  const [target, name] = key.split('/')
  if (!wanted.includes(target)) continue
  if (!existsSync(join(root, 'resources/media', target, name))) delete manifest[key]
}
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')

if (failed.length) {
  console.error(`\n${failed.length} 个文件没有拿到：${failed.join('、')}`)
  console.error('可重试 npm run media:fetch -- --all，已完成的会跳过；仍失败时用 --force 或设置代理。')
  process.exit(1)
}
console.log(`\n${wanted.length} 个平台已就绪：${wanted.join('、')}`)
