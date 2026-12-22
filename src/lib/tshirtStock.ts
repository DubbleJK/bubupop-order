import type { OrderBlock, TshirtItem } from '../types'
import { supabase } from './supabase'

export const COTTON_SIZES = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL'] as const
export const PERFORMANCE_SIZES = ['SS', 'S', 'M', 'L', 'LL', '3L', '4L', '5L'] as const
export const KIDS_SIZES = ['110', '120', '130', '140', '150', '160'] as const
/** 면 성인 사이즈. 기능성은 adultSizes를 쓴다. */
export const ADULT_SIZES = COTTON_SIZES

export type TshirtKind = 'cotton' | 'performance'
export type TshirtColor = 'white' | 'black'
export type StockAudience = 'adult' | 'kids'

export type TshirtOrderStatus = 'none' | 'ordered'

export interface TshirtStockRow {
  id: string
  kind: TshirtKind
  color: TshirtColor
  size: string
  qty: number
  minQty: number
  targetQty: number
  orderStatus: TshirtOrderStatus
  orderedQty: number
  orderedAt: string | null
}

export interface TshirtStockLoad {
  rows: TshirtStockRow[]
  missing: boolean
  error: boolean
}

const KINDS: TshirtKind[] = ['cotton', 'performance']
const COLORS: TshirtColor[] = ['white', 'black']
const PERFORMANCE_ALIASES: Record<string, string> = { XS: 'SS', XL: 'LL', '2XL': '3L', '3XL': '4L' }

export const STOCK_FILTERS: { kind: TshirtKind; color: TshirtColor; label: string; short: string }[] = [
  { kind: 'cotton', color: 'white', label: '면 화이트', short: '면 화이트' },
  { kind: 'cotton', color: 'black', label: '면 블랙', short: '면 블랙' },
  { kind: 'performance', color: 'white', label: '기능성 화이트', short: '기능 화이트' },
  { kind: 'performance', color: 'black', label: '기능성 블랙', short: '기능 블랙' },
]

export function adultSizes(kind: TshirtKind): readonly string[] {
  return kind === 'performance' ? PERFORMANCE_SIZES : COTTON_SIZES
}

export function sizesFor(kind: TshirtKind, audience: StockAudience): readonly string[] {
  return audience === 'kids' ? KIDS_SIZES : adultSizes(kind)
}

export function orderedSizes(kind: TshirtKind): string[] {
  return [...adultSizes(kind), ...KIDS_SIZES]
}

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

export function canonicalSize(kind: TshirtKind, size: string): string {
  if (kind === 'performance' && PERFORMANCE_ALIASES[size]) return PERFORMANCE_ALIASES[size]
  return size
}

export function expectedStock(row: Pick<TshirtStockRow, 'qty' | 'orderedQty'>): number {
  return row.qty + Math.max(0, row.orderedQty || 0)
}

export function defaultTarget(size: string): number {
  return (KIDS_SIZES as readonly string[]).includes(size) ? 5 : 10
}

export function orderNeed(row: Pick<TshirtStockRow, 'qty' | 'targetQty' | 'orderedQty'>): number {
  if (row.targetQty <= 0) return 0
  const projected = expectedStock(row)
  if (projected > 2) return 0
  return Math.max(1, row.targetQty - projected)
}

export function stockTone(qty: number, minQty = 2): '' | 'warn' | 'out' {
  if (qty <= 0) return 'out'
  if (qty <= minQty) return 'warn'
  return ''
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

function mapRows(data: Record<string, unknown>[]): TshirtStockRow[] {
  return data.flatMap(row => {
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
      targetQty: row.target_qty == null || row.target_qty === '' ? defaultTarget(row.size) : Math.max(0, Number(row.target_qty) || 0),
      orderStatus: row.order_status === 'ordered' || Number(row.ordered_qty) > 0 ? 'ordered' : 'none',
      orderedQty: Math.max(0, Number(row.ordered_qty) || 0),
      orderedAt: typeof row.ordered_at === 'string' ? row.ordered_at : null,
    }]
  })
}

export async function loadTshirtStock(): Promise<TshirtStockLoad> {
  if (!supabase) return { rows: [], missing: false, error: false }
  const full = await supabase.from('tshirt_stock').select('id, kind, color, size, qty, min_qty, target_qty, order_status, ordered_qty, ordered_at')
  const withoutOrder = full.error && ((full.error.message || '').includes('order_status') || (full.error.message || '').includes('ordered_qty'))
    ? await supabase.from('tshirt_stock').select('id, kind, color, size, qty, min_qty, target_qty')
    : full
  const result = withoutOrder.error && (withoutOrder.error.message || '').includes('target_qty')
    ? await supabase.from('tshirt_stock').select('id, kind, color, size, qty, min_qty')
    : withoutOrder
  if (result.error) return { rows: [], missing: missingTable(result.error), error: !missingTable(result.error) }
  return { rows: mapRows((result.data ?? []) as Record<string, unknown>[]), missing: false, error: false }
}

export async function adjustTshirtStock(kind: TshirtKind, color: TshirtColor, size: string, delta: number): Promise<{ qty: number | null; missing: boolean; error: string }> {
  if (!supabase) return { qty: null, missing: false, error: '서버에 연결되지 않았습니다.' }
  const nextSize = canonicalSize(kind, size)
  const { data, error } = await supabase.rpc('adjust_tshirt_qty', {
    p_kind: kind,
    p_color: color,
    p_size: nextSize,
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

export async function setTshirtStock(kind: TshirtKind, color: TshirtColor, size: string, qty: number): Promise<{ qty: number | null; missing: boolean; error: string }> {
  if (!supabase) return { qty: null, missing: false, error: '서버에 연결되지 않았습니다.' }
  const nextSize = canonicalSize(kind, size)
  const { data, error } = await supabase.rpc('set_tshirt_qty', {
    p_kind: kind,
    p_color: color,
    p_size: nextSize,
    p_qty: qty,
  })
  if (error) {
    return {
      qty: null,
      missing: missingTable(error) || (error.message || '').includes('set_tshirt_qty'),
      error: missingTable(error) ? '' : error.message || '재고를 바꾸지 못했습니다.',
    }
  }
  const next = typeof data === 'number' ? data : Number(data)
  return { qty: Number.isFinite(next) ? next : null, missing: false, error: '' }
}

function orderRpcError(error: { code?: string; message?: string } | null, name: string): { missing: boolean; error: string } {
  const message = error?.message || ''
  const missing = missingTable(error) || message.includes(name) || message.includes('order_status')
  return {
    missing,
    error: missing ? '발주 상태 표가 아직 서버에 없습니다.' : message || '발주 상태를 바꾸지 못했습니다.',
  }
}

export async function markTshirtOrdered(kind: TshirtKind, color: TshirtColor, size: string, qty: number): Promise<{ qty: number | null; missing: boolean; error: string }> {
  if (!supabase) return { qty: null, missing: false, error: '서버에 연결되지 않았습니다.' }
  const nextSize = canonicalSize(kind, size)
  const { data, error } = await supabase.rpc('mark_tshirt_ordered', {
    p_kind: kind,
    p_color: color,
    p_size: nextSize,
    p_qty: qty,
  })
  if (error) return { qty: null, ...orderRpcError(error, 'mark_tshirt_ordered') }
  const next = typeof data === 'number' ? data : Number(data)
  return { qty: Number.isFinite(next) ? next : null, missing: false, error: '' }
}

export async function cancelTshirtOrder(kind: TshirtKind, color: TshirtColor, size: string): Promise<{ missing: boolean; error: string }> {
  if (!supabase) return { missing: false, error: '서버에 연결되지 않았습니다.' }
  const nextSize = canonicalSize(kind, size)
  const { error } = await supabase.rpc('cancel_tshirt_order', {
    p_kind: kind,
    p_color: color,
    p_size: nextSize,
  })
  if (error) return orderRpcError(error, 'cancel_tshirt_order')
  return { missing: false, error: '' }
}

export async function setTshirtTarget(kind: TshirtKind, color: TshirtColor, size: string, target: number): Promise<{ target: number | null; missing: boolean; error: string }> {
  if (!supabase) return { target: null, missing: false, error: '서버에 연결되지 않았습니다.' }
  const nextSize = canonicalSize(kind, size)
  const { data, error } = await supabase.rpc('set_tshirt_target', {
    p_kind: kind,
    p_color: color,
    p_size: nextSize,
    p_target: target,
  })
  if (error) {
    const message = error.message || ''
    const missing = missingTable(error) || message.includes('set_tshirt_target')
    return { target: null, missing, error: missing ? '기준 수량 저장은 서버 SQL을 실행한 뒤에 됩니다.' : message || '기준 수량을 저장하지 못했습니다.' }
  }
  const next = typeof data === 'number' ? data : Number(data)
  return { target: Number.isFinite(next) ? next : null, missing: false, error: '' }
}

export async function receiveTshirtOrder(kind: TshirtKind, color: TshirtColor, size: string, qty: number): Promise<{ qty: number | null; missing: boolean; error: string }> {
  if (!supabase) return { qty: null, missing: false, error: '서버에 연결되지 않았습니다.' }
  const nextSize = canonicalSize(kind, size)
  const { data, error } = await supabase.rpc('receive_tshirt_order', {
    p_kind: kind,
    p_color: color,
    p_size: nextSize,
    p_qty: qty,
  })
  if (error) return { qty: null, ...orderRpcError(error, 'receive_tshirt_order') }
  const next = typeof data === 'number' ? data : Number(data)
  return { qty: Number.isFinite(next) ? next : null, missing: false, error: '' }
}

function pushJob(
  jobs: { kind: TshirtKind; color: TshirtColor; size: string; delta: number }[],
  pair: { kind: TshirtKind; color: TshirtColor },
  size: string,
  qty: number,
) {
  if (qty > 0) jobs.push({ ...pair, size: canonicalSize(pair.kind, size), delta: -qty })
}

/** 새 발주서 저장 뒤에만 호출한다. 수정 저장은 같은 수량을 두 번 빼지 않는다. */
export async function deductTshirtBlocks(blocks: OrderBlock[]): Promise<string> {
  const jobs: { kind: TshirtKind; color: TshirtColor; size: string; delta: number }[] = []
  for (const block of blocks) {
    if (block.orderType !== 'tshirt' || !block.tshirtItem || !shouldDeductStock(block.tshirtItem)) continue
    const pair = stockPair(block.tshirtItem)
    if (!pair) continue
    const seen = new Set<string>()
    for (const size of adultSizes(pair.kind)) {
      const qty = block.tshirtItem.sizes?.[size] ?? 0
      if (qty > 0) {
        seen.add(canonicalSize(pair.kind, size))
        pushJob(jobs, pair, size, qty)
      }
    }
    for (const [size, qty] of Object.entries(block.tshirtItem.sizes ?? {})) {
      const next = canonicalSize(pair.kind, size)
      if (seen.has(next) || !(qty > 0)) continue
      if (!adultSizes(pair.kind).includes(next) && !KIDS_SIZES.includes(next as typeof KIDS_SIZES[number])) continue
      seen.add(next)
      pushJob(jobs, pair, next, qty)
    }
    for (const entry of block.tshirtItem.kidsSizes ?? []) {
      const next = canonicalSize(pair.kind, entry.size)
      if (!KIDS_SIZES.includes(next as typeof KIDS_SIZES[number]) || seen.has(next)) continue
      seen.add(next)
      pushJob(jobs, pair, next, entry.quantity)
    }
  }
  if (jobs.length === 0) return ''
  const failed: string[] = []
  for (const job of jobs) {
    const result = await adjustTshirtStock(job.kind, job.color, job.size, job.delta)
    if (result.missing) return '발주서는 저장했습니다. 티셔츠 재고 표가 없어 매장 수량은 빼지 못했습니다.'
    if (result.error || result.qty == null) failed.push(`${job.size} ${result.error || '응답 없음'}`)
  }
  if (failed.length) return `발주서는 저장했습니다. 티셔츠 재고를 빼지 못했습니다. ${failed.join(' / ')}`
  return ''
}
