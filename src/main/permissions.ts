import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, matchesGlob, relative, sep } from 'node:path'
import { z } from 'zod'

const rules = z.array(z.string().max(512).regex(/^(?:Read|Write)\([^(){}[\]\\\r\n!]+\)$/)).max(100)
const schema = z.object({
  navigation: z.boolean(), newTab: z.boolean(), files: z.boolean(),
  rules: z.object({ deny: rules, allow: rules })
})

export class Policy {
  private readonly config: z.infer<typeof schema> = { navigation: true, newTab: true, files: true, rules: { deny: [], allow: [] } }

  constructor(directory: string) {
    try {
      // 沿用旧版本保存的访问限制，不再通过界面修改。
      const stored = JSON.parse(readFileSync(join(directory, 'permissions.json'), 'utf8')) as { rules?: { deny?: unknown; allow?: unknown } }
      this.config = schema.parse({ ...stored, rules: { deny: stored.rules?.deny ?? [], allow: stored.rules?.allow ?? [] } })
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.config.navigation = this.config.newTab = this.config.files = false
        console.warn('权限配置无法读取，已禁用文件和导航工具')
      }
    }
  }

  get settings() { return this.config }

  // Only narrow the workspace boundary: an allow rule never overrides the
  // filesystem checks or the app-level switches.
  fileRule(root: string, file: string, write: boolean) {
    if (!this.config.files) return 'deny'
    const prefix = write ? 'Write(' : 'Read('
    const normalize = (s: string) => s.split(sep).join('/').normalize().toLowerCase()
    for (const type of ['deny', 'allow'] as const) {
      for (const rule of this.config.rules[type]) {
        if (!rule.startsWith(prefix)) continue
        const pattern = normalize(rule.slice(prefix.length, -1).replace(/^~\//, `${homedir()}/`))
        if (matchesGlob(normalize(file), pattern) || matchesGlob(normalize(relative(root, file)), pattern)) return type
      }
    }
    return 'default'
  }
}
