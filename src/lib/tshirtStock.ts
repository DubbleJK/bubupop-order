import type { OrderBlock, TshirtItem } from '../types'
import { supabase } from './supabase'

export const ADULT_SIZES = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'] as const
export const KIDS_SIZES = ['110', '120', '130', '140', '150'] as const

export type TshirtKind = 'cotton' | 'performance'
export type TshirtColor = 'white' | 'black'

export interface TshirtStockRow {
  id: string
  kind: TshirtKind
  color: TshirtColor
  size: string
  qty: number
  minQty: number
}

export interface TshirtStockLoad {
  rows: TshirtStockRow[]
  missing: boolean
  error: boolean
}

const KINDS: TshirtKind[] = ['cotton', 'performance']
const COLORS: TshirtColor[] = ['white', 'black']

export const STOCK_FILTERS: { kind: TshirtKind; color: TshirtColor; label: string }[] = [
  { kind: 'cotton', color: 'white', label: '면 화이트' },
  { kind: 'cotton', color: 'black', label: '면 블랙' },
  { kind: 'performance', color: 'white', label: '기능성 화이트' },
  { kind: 'performance', color: 'black', label: '기능성 블랙' },
]

export function stockId(kind: TshirtKind, color: TshirtColor, size: string): string {
  return `${kind}_${color}_${size}`
}

export function stockPair(item: Pick<TshirtItem, 'shirtType' | 'color'>): { kind: TshirtKind; color: TshirtColor } | null {
  const kind: TshirtKind | null = item.shirtType === '면' ? 'cotton' : item.shirtType === '기능성' ? 'performance' : null
  const color: TshirtColor | null = item.color === '화이트' ? 'white' : item.color === '블랙' ? 'black' : null
  if (!kind || !color) return null
  return { kind, color }
}

export function shouldDeductStock(item: TshirtItem): boolean {
  if (!stockPair(item)) return false
  return item.deductStock !== false
}

function asKind(value: unknown): TshirtKind | null {
  return KINDS.includes(value as TshirtKind) ? value as TshirtKind : null
}

function asColor(value: unknown): TshirtColor | null {
  return COLORS.includes(value as TshirtColor) ? value as TshirtColor : null
}

function missingTable(error: { code?: string; message?: string } | null): boolean {
  const message = error?.message || ''
  return error?.code === '42P01' || error?.code === 'PGRST205' || message.includes('tshirt_stock')
}

export async function loadTshirtStock(): Promise<TshirtStockLoad> {
  if (!supabase) return { rows: [], missing: false, error: false }
  const { data, error } = await supabase.from('tshirt_stock').select('id, kind, color, size, qty, min_qty')
  if (error) return { rows: [], missing: missingTable(error), error: !missingTable(error) }
  const rows = (data ?? []).flatMap(row => {
    const kind = asKind(row.kind)
    const color = asColor(row.color)
    if (!kind || !color || typeof row.size !== 'string') return []
    return [{
      id: typeof row.id === 'string' ? row.id : stockId(kind, color, row.size),
      kind,
      color,
      size: row.size,
      qty: Number(row.qty) || 0,
      minQty: Number(row.min_qty) || 0,
    }]
  })
  return { rows, missing: false, error: false }
}

export async function adjustTshirtStock(kind: TshirtKind, color: TshirtColor, size: string, delta: number): Promise<{ qty: number | null; missing: boolean; error: string }> {
  if (!supabase) return { qty: null, missing: false, error: '서버에 연결되지 않았습니다.' }
  const { data, error } = await supabase.rpc('adjust_tshirt_qty', {
    p_kind: kind,
    p_color: color,
    p_size: size,
    p_delta: delta,
  })
  if (error) {
    return {
      qty: null,
      missing: missingTable(error) || (error.message || '').includes('adjust_tshirt_qty'),
      error: missingTable(error) ? '' : error.message || '재고를 바꾸지 못했습니다.',
    }
  }
  const qty = typeof data === 'number' ? data : Number(data)
  return { qty: Number.isFinite(qty) ? qty : null, missing: false, error: '' }
}

/** 새 발주서 저장 뒤에만 호출한다. 수정 저장은 같은 수량을 두 번 빼지 않는다. */
export async function deductTshirtBlocks(blocks: OrderBlock[]): Promise<string> {
  const jobs: { kind: TshirtKind; color: TshirtColor; size: string; delta: number }[] = []
  for (const block of blocks) {
    if (block.orderType !== 'tshirt' || !block.tshirtItem || !shouldDeductStock(block.tshirtItem)) continue
    const pair = stockPair(block.tshirtItem)
    if (!pair) continue
    for (const size of ADULT_SIZES) {
      const qty = block.tshirtItem.sizes?.[size] ?? 0
      if (qty > 0) jobs.push({ ...pair, size, delta: -qty })
    }
  }
  if (jobs.length === 0) return ''
  for (const job of jobs) {
    const result = await adjustTshirtStock(job.kind, job.color, job.size, job.delta)
    if (result.missing) return '발주서는 저장했습니다. 티셔츠 재고 표가 없어 매장 수량은 빼지 못했습니다.'
    if (result.error) return `발주서는 저장했습니다. 티셔츠 재고를 빼지 못했습니다. ${result.error}`
  }
  return ''
}
