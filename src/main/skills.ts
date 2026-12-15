import {
  closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'

interface Skill {
  name: string
  description: string
  body?: string
}

const maxFile = 64 * 1024
const maxHeader = 8 * 1024
const frontmatter = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/

function readSkill(file: string, selected: Set<string>): Skill | undefined {
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.size > maxFile || realpathSync(file) !== file) return
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const opened = fstatSync(fd)
    if (opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size > maxFile) return

    // 索引只读到 YAML 结束；用户明确选中后才从同一文件描述符继续读正文。
    const buffer = Buffer.alloc(opened.size)
    let length = 0
    let header: RegExpExecArray | null = null
    while (length < Math.min(maxHeader, opened.size)) {
      const size = readSync(fd, buffer, length, Math.min(1024, maxHeader - length, opened.size - length), length)
      if (!size) return
      length += size
      header = frontmatter.exec(buffer.toString('utf8', 0, length))
      if (header && (length === opened.size || header[0].endsWith('\n'))) break
      header = null
    }
    if (!header) return
    const meta = parse(header[1], { maxAliasCount: 0, logLevel: 'error' })
    if (typeof meta?.name !== 'string' || typeof meta.description !== 'string') return
    const name = meta.name.trim()
    const description = meta.description.replace(/\s+/g, ' ').trim().slice(0, 512)
    if (!/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,63}$/u.test(name) || !description) return
    if (!selected.has(name)) return { name, description }

    while (length < opened.size) {
      const size = readSync(fd, buffer, length, opened.size - length, length)
      if (!size) return
      length += size
    }
    return { name, description, body: buffer.toString('utf8').trim() }
  } finally {
    closeSync(fd)
  }
}

export class Skills {
  private readonly roots: string[]

  constructor(directory: string) {
    // 应用自己的技能目录优先，同时读取 Claude Code 的技能目录：
    // 用户常在 ~/.claude/skills 维护技能，软链到别处也很常见，这里按真实路径读取。
    const claude = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
    this.roots = [join(directory, 'skills'), join(claude, 'skills')]
  }

  private scan(selected = new Set<string>()): Skill[] {
    const index = new Map<string, Skill>()
    for (const root of this.roots) this.load(root, index, selected)
    return [...index.values()].sort((a, b) => a.name.localeCompare(b.name))
  }

  private load(root: string, index: Map<string, Skill>, selected: Set<string>) {
    try {
      const base = realpathSync(root)
      if (!lstatSync(base).isDirectory()) return
      const folders = readdirSync(base, { withFileTypes: true })
        .filter(entry => entry.isDirectory() || entry.isSymbolicLink())
        .map(entry => entry.name).sort()
      // 路径只来自本地枚举，渲染进程传入的名称只做匹配。
      for (const folder of folders) {
        try {
          // 技能目录本身可以是软链，但 SKILL.md 必须是真实文件，不在链接目标之外取值。
          const target = realpathSync(join(base, folder))
          if (!lstatSync(target).isDirectory()) continue
          const skill = readSkill(join(target, 'SKILL.md'), selected)
          if (skill && !index.has(skill.name)) {
            index.set(skill.name, skill)
            selected.delete(skill.name)
          }
        } catch { /* 单个技能损坏、被删除或无法读取，不影响其他技能。 */ }
      }
    } catch { /* 未创建或不可访问的技能目录视为空。 */ }
  }

  list(): { name: string; description: string }[] {
    return this.scan()
  }

  prompt(names: string[]): string {
    const skills = this.scan(new Set(names))
    if (!skills.length) return ''
    const index = skills.map(s => `/${s.name}: ${s.description}`).join('\n')
    const bodies = skills.filter(s => s.body).map(s => `## 技能：${s.name}\n\n${s.body}`)
    return [`可用本地技能（仅使用用户明确选中的技能）：\n${index}`, ...bodies].join('\n\n')
  }
}
