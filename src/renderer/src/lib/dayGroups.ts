const dateFormat = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' })
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
export const timeOf = (time: number) => clock.format(time)

// Input is newest first. Use local calendar boundaries, including on DST changes.
export function dayGroups<T extends { time: number }>(rows: T[]) {
  const today = new Date()
  const midnight = today.setHours(0, 0, 0, 0)
  const yesterday = today.setDate(today.getDate() - 1)
  const groups = new Map<number, { title: string; rows: T[] }>()
  for (const row of rows) {
    const date = new Date(row.time).setHours(0, 0, 0, 0)
    const prefix = date === midnight ? '今天 · ' : date === yesterday ? '昨天 · ' : ''
    if (!groups.has(date)) groups.set(date, { title: prefix + dateFormat.format(date), rows: [] })
    groups.get(date)!.rows.push(row)
  }
  return Array.from(groups.values())
}
