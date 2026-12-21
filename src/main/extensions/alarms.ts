interface Alarm { name: string; scheduledTime: number; periodInMinutes?: number }

// Timers live in the main process so a suspended MV3 worker can receive the event.
export class ExtensionAlarms {
  private readonly entries = new Map<string, { alarm: Alarm; timer: NodeJS.Timeout }>()

  constructor(private fire: (alarm: Alarm) => void) {}

  clear(name: string) {
    const entry = this.entries.get(name)
    if (!entry) return false
    clearTimeout(entry.timer)
    return this.entries.delete(name)
  }

  clearAll() {
    const changed = this.entries.size > 0
    for (const name of this.entries.keys()) this.clear(name)
    return changed
  }

  invoke(method: string, args: any[]) {
    const name = typeof args[0] === 'string' ? args[0] : ''
    switch (method) {
      case 'alarms.clear': return this.clear(name)
      case 'alarms.clearAll': return this.clearAll()
      case 'alarms.get': return this.entries.get(name)?.alarm
      case 'alarms.getAll': return Array.from(this.entries.values(), item => item.alarm)
      case 'alarms.create': {
        const { when, delayInMinutes, periodInMinutes } = args.at(-1) ?? {}
        const delay = delayInMinutes ?? periodInMinutes
        if ((when != null && (!Number.isFinite(when) || delayInMinutes != null)) ||
          (when == null && (!Number.isFinite(delay) || delay < 0)) ||
          (periodInMinutes != null && (!Number.isFinite(periodInMinutes) || periodInMinutes < 0.5))) {
          throw new Error('无效的扩展定时器参数')
        }
        if (this.entries.size >= 500 && !this.entries.has(name)) throw new Error('扩展定时器过多')
        this.clear(name)
        this.schedule({ name, scheduledTime: when ?? Date.now() + delay * 60000, periodInMinutes })
        return
      }
      default: throw new Error('不支持的定时器操作')
    }
  }

  private schedule(alarm: Alarm) {
    const wait = Math.min(2147483647, Math.max(0, alarm.scheduledTime - Date.now()))
    const timer = setTimeout(() => {
      if (Date.now() < alarm.scheduledTime) return this.schedule(alarm)
      this.entries.delete(alarm.name)
      if (alarm.periodInMinutes) {
        this.schedule({ ...alarm, scheduledTime: Date.now() + alarm.periodInMinutes * 60000 })
      }
      this.fire(alarm)
    }, wait)
    this.entries.set(alarm.name, { alarm, timer })
  }
}
