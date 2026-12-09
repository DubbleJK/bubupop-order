import type { OrderListDef } from './orderLanes'
import { supabase } from './supabase'

const STORAGE_KEY = 'bubupop-order-lists'
export const ORDER_LISTS_ROW_ID = '__settings_order_lists__'
const SETTINGS_DATE = '1970-01-01'

interface ListStore {
  lists: OrderListDef[]
  updatedAt: string
}

function isList(value: unknown): value is OrderListDef {
  if (!value || typeof value !== 'object') return false
  const row = value as OrderListDef
  const idOk = row.id === 'print' || row.id === 'final' || row.id.startsWith('list-')
  return typeof row.id === 'string' && idOk && typeof row.name === 'string' && row.name.trim().length > 0
}

function parseStore(raw: unknown): ListStore | null {
  if (!raw || typeof raw !== 'object') return null
  const store = raw as ListStore
  if (!Array.isArray(store.lists) || typeof store.updatedAt !== 'string') return null
  return { lists: store.lists.filter(isList), updatedAt: store.updatedAt }
}

function readLocal(): ListStore | null {
  try {
    return parseStore(JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'))
  } catch {
    return null
  }
}

function writeLocal(store: ListStore): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store))
  } catch {
    /* 이 기기 저장이 안 되어도 화면의 목록은 유지한다 */
  }
}

async function writeServer(store: ListStore): Promise<boolean> {
  if (!supabase) return true
  const { error } = await supabase.from('orders').upsert({
    id: ORDER_LISTS_ROW_ID,
    date_key: SETTINGS_DATE,
    order_data: store,
  })
  if (error) {
    console.warn('[orderLists] save error', error)
    return false
  }
  return true
}

export async function loadOrderLists(): Promise<OrderListDef[]> {
  const local = readLocal()
  if (!supabase) return local?.lists ?? []
  const { data, error } = await supabase.from('orders').select('order_data').eq('id', ORDER_LISTS_ROW_ID).maybeSingle()
  if (error) return local?.lists ?? []
  const remote = parseStore(data?.order_data)
  if (!remote) {
    if (local?.lists.length) void writeServer(local)
    return local?.lists ?? []
  }
  if (local && local.updatedAt > remote.updatedAt) {
    void writeServer(local)
    return local.lists
  }
  writeLocal(remote)
  return remote.lists
}

export async function saveOrderLists(lists: OrderListDef[]): Promise<boolean> {
  const store = { lists, updatedAt: new Date().toISOString() }
  writeLocal(store)
  return writeServer(store)
}
