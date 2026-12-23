import { withBuiltinLists, type OrderListDef } from './orderLanes'
import { supabase } from './supabase'
import type { RepeatType } from './recurringDate'

export type { RepeatType }
export { kstToday, recurringDue, shouldGenerate } from './recurringDate'

export interface RecurringTask {
  id: string
  title: string
  targetList: string
  repeatType: RepeatType
  repeatDays: number[]
  active: boolean
  lastGeneratedDate: string | null
  updatedAt: string
}

export const WEEKDAY_CHOICES = [
  { day: 1, label: '월' },
  { day: 2, label: '화' },
  { day: 3, label: '수' },
  { day: 4, label: '목' },
  { day: 5, label: '금' },
  { day: 6, label: '토' },
  { day: 0, label: '일' },
] as const

function missingApi(error: { code?: string; message?: string } | null): boolean {
  const text = `${error?.code ?? ''} ${error?.message ?? ''}`
  return text.includes('PGRST202') || text.includes('PGRST205') || text.includes('42P01') || text.includes('schema cache') || text.includes('recurring_tasks')
}

function mapTask(row: Record<string, unknown>): RecurringTask | null {
  const repeatType = row.repeat_type === 'monthly' ? 'monthly' : row.repeat_type === 'weekly' ? 'weekly' : null
  if (!repeatType || typeof row.id !== 'string' || typeof row.title !== 'string' || typeof row.target_list !== 'string') return null
  const days = Array.isArray(row.repeat_days) ? row.repeat_days.map(day => Number(day)).filter(day => Number.isInteger(day)) : []
  return {
    id: row.id,
    title: row.title,
    targetList: row.target_list,
    repeatType,
    repeatDays: days,
    active: row.active !== false,
    lastGeneratedDate: typeof row.last_generated_date === 'string' ? row.last_generated_date.slice(0, 10) : null,
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : '',
  }
}

export async function loadRecurringTasks(): Promise<{ tasks: RecurringTask[]; missing: boolean; error: string }> {
  if (!supabase) return { tasks: [], missing: false, error: '서버에 연결되지 않았습니다.' }
  const { data, error } = await supabase.from('recurring_tasks').select('id, title, target_list, repeat_type, repeat_days, active, last_generated_date, updated_at').order('title')
  if (error) return { tasks: [], missing: missingApi(error), error: missingApi(error) ? '반복 일정 표가 아직 없습니다.' : error.message || '반복 일정을 불러오지 못했습니다.' }
  return { tasks: ((data ?? []) as Record<string, unknown>[]).map(mapTask).filter((task): task is RecurringTask => task !== null), missing: false, error: '' }
}

export async function saveRecurringTask(task: Omit<RecurringTask, 'updatedAt' | 'lastGeneratedDate'> & { lastGeneratedDate?: string | null }): Promise<{ error: string }> {
  if (!supabase) return { error: '서버에 연결되지 않았습니다.' }
  const { error } = await supabase.rpc('save_recurring_task', {
    p_id: task.id,
    p_title: task.title,
    p_target_list: task.targetList,
    p_repeat_type: task.repeatType,
    p_repeat_days: task.repeatDays,
    p_active: task.active,
  })
  if (error) return { error: missingApi(error) ? '반복 일정 저장은 서버 SQL을 실행한 뒤에 됩니다.' : error.message || '반복 일정을 저장하지 못했습니다.' }
  return { error: '' }
}

export async function deleteRecurringTask(id: string): Promise<{ error: string }> {
  if (!supabase) return { error: '서버에 연결되지 않았습니다.' }
  const { error } = await supabase.rpc('delete_recurring_task', { p_id: id })
  if (error) return { error: missingApi(error) ? '반복 일정 삭제는 서버 SQL을 실행한 뒤에 됩니다.' : error.message || '반복 일정을 지우지 못했습니다.' }
  return { error: '' }
}

/** 오늘 조건에 맞는 반복 일정을 기존 목록에 한 건씩 넣는다. 같은 날 다시 불러도 늘지 않는다. */
export async function generateRecurringTasks(): Promise<{ created: number; missing: boolean; error: string }> {
  if (!supabase) return { created: 0, missing: false, error: '' }
  const { data, error } = await supabase.rpc('generate_recurring_tasks')
  if (error) return { created: 0, missing: missingApi(error), error: missingApi(error) ? '' : error.message || '반복 일정을 만들지 못했습니다.' }
  const created = typeof data === 'number' ? data : Number(data)
  return { created: Number.isFinite(created) ? created : 0, missing: false, error: '' }
}

export function listChoices(lists: OrderListDef[]): OrderListDef[] {
  return withBuiltinLists(lists)
}
