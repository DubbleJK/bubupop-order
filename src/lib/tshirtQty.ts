import type { OrderBlock, TshirtItem } from '../types'
import {
  KIDS_SIZES,
  adultSizes,
  canonicalSize,
  shouldDeductStock,
  stockPair,
  type TshirtColor,
  type TshirtKind,
} from './tshirtStock'

export interface TshirtQtyJob {
  key: string
  kind: TshirtKind
  color: TshirtColor
  size: string
  delta: number
}

export function tshirtQtyKey(kind: TshirtKind, color: TshirtColor, size: string): string {
  return `${kind}|${color}|${canonicalSize(kind, size)}`
}

export function tshirtQtyLabel(key: string): string {
  const [kind, color, size] = key.split('|')
  const kindLabel = kind === 'performance' ? '기능성' : '면'
  const colorLabel = color === 'black' ? '블랙' : '화이트'
  return `${kindLabel} ${colorLabel} ${size}`
}

function addQty(map: Map<string, number>, seen: Set<string>, item: TshirtItem, size: string, qty: number) {
  const pair = stockPair(item)
  if (!pair || !(qty > 0)) return
  const next = canonicalSize(pair.kind, size)
  if (seen.has(next)) return
  const adult = (adultSizes(pair.kind) as readonly string[]).includes(next)
  const kids = (KIDS_SIZES as readonly string[]).includes(next)
  if (!adult && !kids) return
  seen.add(next)
  const key = tshirtQtyKey(pair.kind, pair.color, next)
  map.set(key, (map.get(key) ?? 0) + qty)
}

/** 재고에서 빼거나 되돌릴 티셔츠 수량을 종류·색상·사이즈별로 모은다. */
export function aggregateTshirtQty(blocks: OrderBlock[]): Map<string, number> {
  const map = new Map<string, number>()
  for (const block of blocks) {
    if (block.orderType !== 'tshirt' || !block.tshirtItem || !shouldDeductStock(block.tshirtItem)) continue
    if (!stockPair(block.tshirtItem)) continue
    const seen = new Set<string>()
    const item = block.tshirtItem
    const pair = stockPair(item)
    if (!pair) continue
    for (const size of adultSizes(pair.kind)) {
      addQty(map, seen, item, size, item.sizes?.[size] ?? 0)
    }
    for (const [size, qty] of Object.entries(item.sizes ?? {})) {
      addQty(map, seen, item, size, qty)
    }
    for (const entry of item.kidsSizes ?? []) {
      addQty(map, seen, item, entry.size, entry.quantity)
    }
  }
  return map
}

/** 이전 수량에서 새 수량을 뺀 값. 늘면 음수(차감), 줄면 양수(복구). */
export function tshirtStockDeltas(oldBlocks: OrderBlock[], newBlocks: OrderBlock[]): TshirtQtyJob[] {
  const oldMap = aggregateTshirtQty(oldBlocks)
  const newMap = aggregateTshirtQty(newBlocks)
  const keys = new Set([...oldMap.keys(), ...newMap.keys()])
  const jobs: TshirtQtyJob[] = []
  for (const key of keys) {
    const delta = (oldMap.get(key) ?? 0) - (newMap.get(key) ?? 0)
    if (delta === 0) continue
    const [kind, color, size] = key.split('|') as [TshirtKind, TshirtColor, string]
    jobs.push({ key, kind, color, size, delta })
  }
  return jobs
}
