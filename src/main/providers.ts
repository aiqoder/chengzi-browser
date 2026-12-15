import { safeStorage } from 'electron'
import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MIN_CONTEXT_WINDOW } from '../shared/context-window'
import type { ModelConfig } from '../shared/types'

type Entry = { config: ModelConfig; encrypted: string }

function publicConfig({ config, encrypted }: Entry): ModelConfig {
  return { ...config, models: config.models?.slice(), hasKey: !!encrypted }
}

function baseURL(input: string) {
  const url = URL.parse(input.trim())
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
    throw new Error('请填写完整的接口地址，需以 http:// 或 https:// 开头')
  }
  if (url.username || url.password || /[?#]/.test(url.href)) {
    throw new Error('接口地址不能包含账号、查询参数或片段')
  }
  return url.href.replace(/\/+$/, '').replace(/\/models$/i, '')
}

// 只选取公开字段，不信任 IPC 传入的 hasKey，也不把磁盘中的额外字段返回给界面。
function normalize(input: ModelConfig, probing = false): ModelConfig {
  const { provider, id, contextWindow } = input
  if (provider !== 'gateway' && provider !== 'openai' && provider !== 'anthropic') throw new Error('未知的模型协议')
  const endpoint = provider === 'gateway' ? '' : baseURL(input.endpoint)
  const model = input.model?.trim() || ''
  const ids = input.models ?? [model]
  if (!Array.isArray(ids)) throw new Error('无效的模型列表')
  const models = [...new Set(ids.map(value => typeof value === 'string' ? value.trim() : ''))]
  if (!probing && (!models.includes(model) || models.some(value => !value || value.length > 160))) {
    throw new Error('请选择或手填有效的模型 ID')
  }
  if (id !== undefined && (typeof id !== 'string' || !id || id.length > 80)) throw new Error('无效的服务 ID')
  const name = input.name?.trim() || (endpoint ? new URL(endpoint).host : 'Vercel AI Gateway')
  if (name.length > 80) throw new Error('服务名称不能超过 80 个字符')
  if (!probing && contextWindow !== undefined &&
      (!Number.isInteger(contextWindow) || contextWindow <= 0 || contextWindow > 2_000_000)) {
    throw new Error('上下文窗口必须是 1 到 2,000,000 之间的整数')
  }
  const reasoning = typeof input.reasoning === 'boolean' ? input.reasoning : undefined
  const vision = typeof input.vision === 'boolean' ? input.vision : undefined
  const maxOutput = input.maxOutput === undefined ? undefined : Number(input.maxOutput)
  if (maxOutput !== undefined && (!Number.isInteger(maxOutput) || maxOutput < 256 || maxOutput > 1_000_000)) {
    throw new Error('最大输出必须是 256 到 1,000,000 之间的整数')
  }
  return { id, name, provider, endpoint, model, models, contextWindow, reasoning, vision, maxOutput, hasKey: false }
}

function storage() {
  if (!safeStorage.isEncryptionAvailable() ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
    throw new Error('系统密钥存储不可用，请解锁系统密钥库后重试')
  }
  return safeStorage
}

function decrypt(encrypted?: string) {
  if (!encrypted) return
  const vault = storage()
  try { return vault.decryptString(Buffer.from(encrypted, 'base64')) }
  catch { throw new Error('无法解密已保存的密钥，请重新输入 API Key') }
}

function networkError(error: unknown, signal: AbortSignal) {
  const { cause, name } = error as { cause?: { code?: string }; name?: string }
  const code = cause?.code
  if (signal.aborted || name === 'TimeoutError' || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') {
    return new Error('连接超时，请检查网络和接口地址')
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new Error('DNS 解析失败，请检查域名')
  if (code === 'ECONNREFUSED') return new Error('连接被拒绝，请检查服务是否启动及端口是否正确')
  return new Error('连接失败，请检查网络、证书和接口地址（不允许重定向）')
}

export class Providers {
  private readonly file: string
  private entries: Entry[] = []
  private active = ''
  private loadFailed = false

  constructor(directory: string) {
    this.file = join(directory, 'providers.json')
    try {
      const saved = JSON.parse(readFileSync(this.file, 'utf8'))
      this.entries = saved.providers.map(({ config, encrypted }: Entry) => {
        const item = normalize(config)
        if (!item.id || typeof encrypted !== 'string') throw new Error()
        return { config: item, encrypted }
      })
      this.active = saved.active
    } catch (error) {
      // 新文件存在时绝不回读旧文件，避免删除的服务或密钥再次出现。
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.loadFailed = true
        return
      }
      try {
        const saved = JSON.parse(readFileSync(join(directory, 'model.json'), 'utf8'))
        const config = normalize(saved.config)
        this.active = config.id = 'legacy'
        this.entries = [{ config, encrypted: typeof saved.encrypted === 'string' ? saved.encrypted : '' }]
      } catch { /* 首次启动或旧配置不受支持时不启用模型。 */ }
    }
  }

  private commit(entries: Entry[], active: string) {
    if (this.loadFailed) throw new Error('无法读取 providers.json，为避免覆盖已有配置，请检查文件后重启')
    const tmp = `${this.file}.${randomUUID()}.tmp`
    try {
      writeFileSync(tmp, JSON.stringify({ active, providers: entries }), { flag: 'wx', mode: 0o600 })
      renameSync(tmp, this.file)
    } catch {
      rmSync(tmp, { force: true })
      throw new Error('无法保存模型服务，请检查配置目录权限和磁盘空间')
    }
    this.entries = entries
    this.active = active
  }

  private find(id?: string) {
    return this.entries.find(entry => entry.config.id === id)
  }

  private retained(config: ModelConfig) {
    const entry = this.find(config.id)
    // 密钥只属于同一条服务记录、同一协议和完全相同的端点。
    return entry && entry.config.provider === config.provider && entry.config.endpoint === config.endpoint
      ? entry.encrypted : ''
  }

  settings(): ModelConfig | null {
    const entry = this.find(this.active)
    return entry ? publicConfig(entry) : null
  }

  list(): ModelConfig[] {
    return this.entries.map(publicConfig)
  }

  activate(id: string, model?: string): ModelConfig {
    const entry = this.find(id)
    if (!entry) throw new Error('模型服务已移除，请重新选择')
    if (model !== undefined && !entry.config.models?.includes(model)) throw new Error('模型已移除，请重新选择')
    const updated = { ...entry, config: { ...entry.config, model: model ?? entry.config.model } }
    this.commit(this.entries.map(item => item === entry ? updated : item), id)
    return publicConfig(updated)
  }

  key(): string | undefined {
    return decrypt(this.find(this.active)?.encrypted)
  }

  save(input: ModelConfig, key?: string): ModelConfig {
    const config = normalize(input)
    // Only enforce the new minimum on edits, not when loading old providers.
    if (config.contextWindow !== undefined && config.contextWindow < MIN_CONTEXT_WINDOW) {
      throw new Error('上下文窗口至少为 64K（64,000 tokens）')
    }
    config.id ??= randomUUID()
    let encrypted = key === undefined ? this.retained(config) : ''
    if (key?.trim()) {
      const vault = storage()
      try { encrypted = vault.encryptString(key.trim()).toString('base64') }
      catch { throw new Error('系统密钥库加密失败，未保存设置') }
    }
    if (config.provider !== 'openai' && !encrypted) throw new Error('该服务需要 API Key')
    const entry = { config, encrypted }
    const previous = this.find(config.id)
    const entries = previous ? this.entries.map(item => item === previous ? entry : item) : [...this.entries, entry]
    this.commit(entries, config.id)
    return publicConfig(entry)
  }

  remove(id: string): ModelConfig | null {
    if (!this.find(id)) return this.settings()
    // 不擅自将后续对话切到另一家服务。
    this.commit(this.entries.filter(entry => entry.config.id !== id), id === this.active ? '' : this.active)
    return this.settings()
  }

  async probe(input: ModelConfig, key?: string): Promise<{ models: string[]; ms: number }> {
    const config = normalize(input, true)
    const secret = key === undefined ? decrypt(this.retained(config)) : key.trim()
    if (!secret && config.provider !== 'openai') throw new Error('该服务需要 API Key')
    const endpoint = `${config.endpoint || 'https://ai-gateway.vercel.sh/v1'}/models`
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (config.provider === 'anthropic') {
      headers['anthropic-version'] = '2023-06-01'
      headers['x-api-key'] = secret!
    } else if (secret) headers.Authorization = `Bearer ${secret}`

    const start = performance.now()
    const signal = AbortSignal.timeout(12000)
    let response: Response
    try { response = await fetch(endpoint, { headers, signal, redirect: 'error' }) }
    catch (error) { throw networkError(error, signal) }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      const hint = [401, 403].includes(response.status) ? '请检查 API Key 与访问权限' : '请检查接口地址或手填模型 ID'
      throw new Error(`HTTP ${response.status} · ${endpoint} · ${hint}`)
    }
    // 不透传远端的响应正文或异常，避免服务端回显认证信息。
    let result: { data?: { id?: string }[] }
    try { result = await response.json() }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw networkError(error, signal)
      throw new Error('端点未返回 JSON，请检查接口地址或手填模型 ID')
    }
    if (!Array.isArray(result?.data)) throw new Error('端点未返回模型列表，可手填模型 ID')
    const models = new Set<string>()
    for (const item of result.data) {
      const id = typeof item?.id === 'string' ? item.id.trim() : ''
      if (id && id.length <= 160 && (!secret || !id.includes(secret))) models.add(id)
    }
    if (result.data.length && !models.size) throw new Error('端点未返回有效的模型 ID，可手动填写')
    return { models: [...models], ms: Math.round(performance.now() - start) }
  }
}
