export type RepeatType = 'weekly' | 'monthly'

export interface RecurringDueTask {
  active?: boolean
  repeatType: RepeatType
  repeatDays: number[]
  lastGeneratedDate?: string | null
}

/** KST 기준 오늘. YYYY-MM-DD */
export function kstToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
}

function partsOf(dateKey: string): { year: number; month: number; day: number; weekday: number } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return null
  const year = Number(dateKey.slice(0, 4))
  const month = Number(dateKey.slice(5, 7))
  const day = Number(dateKey.slice(8, 10))
  const weekday = new Date(`${dateKey}T12:00:00+09:00`).getDay()
  return { year, month, day, weekday }
}

function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

/** 오늘이 반복 조건에 해당하는지. 매달 없는 날짜는 그달 말일로 본다. */
export function recurringDue(task: Pick<RecurringDueTask, 'repeatType' | 'repeatDays'>, dateKey: string): boolean {
  const parts = partsOf(dateKey)
  if (!parts || task.repeatDays.length === 0) return false
  if (task.repeatType === 'weekly') return task.repeatDays.includes(parts.weekday)
  const last = lastDayOfMonth(parts.year, parts.month)
  return task.repeatDays.some(day => {
    if (!Number.isInteger(day) || day < 1 || day > 31) return false
    return parts.day === Math.min(day, last)
  })
}

export function shouldGenerate(task: RecurringDueTask, dateKey: string): boolean {
  return task.active !== false && task.lastGeneratedDate !== dateKey && recurringDue(task, dateKey)
}
