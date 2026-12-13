export interface Skill {
  name: string
  description: string
}

export interface SlashToken {
  start: number
  query: string
}

export function findSlashToken(text: string, caret: number): SlashToken | null {
  if (caret < 1 || caret > text.length) return null
  for (let i = caret - 1; i >= 0; i--) {
    if (text[i] === '/') {
      if (i > 0 && !/\s/.test(text[i - 1])) return null
      return { start: i, query: text.slice(i + 1, caret) }
    }
    if (/\s/.test(text[i])) return null
  }
  return null
}

export function filterSkills(skills: Skill[], query: string): Skill[] {
  const needle = query.toLowerCase()
  const names: Skill[] = []
  const descriptions: Skill[] = []
  for (const skill of skills) {
    if (skill.name.toLowerCase().includes(needle)) names.push(skill)
    else if (skill.description.toLowerCase().includes(needle)) descriptions.push(skill)
  }
  return names.concat(descriptions)
}

export const maxLength = 12_000

export function limitText(text: string, available = maxLength): string {
  const value = text.replace(/\r\n?/g, '\n')
  if (value.length <= available) return value
  // 不从 emoji 的代理对中间截断。
  return value.slice(0, available).replace(/[\uD800-\uDBFF]$/, '')
}
