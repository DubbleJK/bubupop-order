const QUEUE_KEY = 'bubupop-check-queue-v1'

export interface CheckSaveJob {
  id: string
  kind: 'save'
  orderId: string
  alsoComplete: boolean
  failedAt: string
  message: string
  attempts: number
}

export interface CheckDeleteJob {
  id: string
  kind: 'delete'
  orderId: string
  failedAt: string
  message: string
  attempts: number
}

export type CheckJob = CheckSaveJob | CheckDeleteJob

export function saveJobId(orderId: string): string {
  return `save:${orderId}`
}

export function deleteJobId(orderId: string): string {
  return `delete:${orderId}`
}

export function upsertCheckJob(queue: CheckJob[], job: CheckJob): CheckJob[] {
  return [...queue.filter(row => row.orderId !== job.orderId), job]
}

export function dropCheckJobs(queue: CheckJob[], orderId: string): CheckJob[] {
  return queue.filter(row => row.orderId !== orderId)
}

function asJob(value: unknown): CheckJob | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Partial<CheckJob> & { order?: unknown }
  if (row.order) return null
  if ((row.kind !== 'save' && row.kind !== 'delete') || typeof row.id !== 'string' || typeof row.orderId !== 'string') return null
  const base = {
    id: row.id,
    orderId: row.orderId,
    failedAt: typeof row.failedAt === 'string' ? row.failedAt : '',
    message: typeof row.message === 'string' ? row.message : '',
    attempts: typeof row.attempts === 'number' ? row.attempts : 1,
  }
  if (row.kind === 'save') return { ...base, kind: 'save', alsoComplete: Boolean(row.alsoComplete) }
  return { ...base, kind: 'delete' }
}

export function readCheckQueue(storage: Pick<Storage, 'getItem' | 'setItem'> | null = browserStorage()): CheckJob[] {
  if (!storage) return []
  try {
    const rawText = storage.getItem(QUEUE_KEY) || '[]'
    const raw = JSON.parse(rawText) as unknown[]
    const jobs = Array.isArray(raw) ? raw.flatMap(row => {
      const job = asJob(row)
      return job ? [job] : []
    }) : []
    const stored = JSON.stringify(jobs)
    if (stored !== rawText && rawText !== '[]') storage.setItem(QUEUE_KEY, stored)
    return jobs
  } catch {
    return []
  }
}

export function writeCheckQueue(queue: CheckJob[], storage: Pick<Storage, 'setItem'> | null = browserStorage()): void {
  if (!storage) return
  try {
    storage.setItem(QUEUE_KEY, JSON.stringify(queue.map(job => asJob(job)).filter((job): job is CheckJob => job !== null)))
  } catch {
    /* 대기열을 남기지 못하면 화면의 다시 시도만 이번 탭에서 유지한다 */
  }
}

function browserStorage(): Storage | null {
  try {
    return localStorage
  } catch {
    return null
  }
}
