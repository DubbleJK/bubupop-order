import type { OrderListItem } from '../types'

export const PRINT_LANE = 'print'
export const FINAL_LANE = 'final'

export interface OrderListDef {
  id: string
  name: string
  tone?: string
}

export const LIST_TONE_CHOICES = [
  { id: '0', label: '황토' },
  { id: '1', label: '파랑' },
  { id: '2', label: '초록' },
  { id: '3', label: '보라' },
  { id: '4', label: '장미' },
  { id: '5', label: '청록' },
  { id: '6', label: '주황' },
  { id: '7', label: '남색' },
  { id: '8', label: '자주' },
  { id: '9', label: '올리브' },
] as const

const TONE_IDS = new Set<string>(LIST_TONE_CHOICES.map(choice => choice.id))

export function listTone(list: { id: string; tone?: string }): string {
  if (list.tone && TONE_IDS.has(list.tone)) return list.tone
  if (list.id === PRINT_LANE) return '0'
  if (list.id === FINAL_LANE) return '1'
  let sum = 0
  for (let i = 0; i < list.id.length; i += 1) sum += list.id.charCodeAt(i)
  return String(2 + (sum % 4))
}

export const DEFAULT_ORDER_LISTS: OrderListDef[] = [
  { id: PRINT_LANE, name: '할일 목록' },
  { id: FINAL_LANE, name: '최종 목록' },
]

export function withBuiltinLists(lists: OrderListDef[]): OrderListDef[] {
  const seen = new Set<string>()
  const next: OrderListDef[] = []
  lists.forEach(list => {
    const name = list.name.trim()
    if (!name || seen.has(list.id)) return
    seen.add(list.id)
    const tone = list.tone && TONE_IDS.has(list.tone) ? list.tone : undefined
    next.push(tone ? { id: list.id, name, tone } : { id: list.id, name })
  })
  const missing = DEFAULT_ORDER_LISTS.filter(list => !seen.has(list.id))
  return [...missing, ...next]
}

export function laneKey(item: OrderListItem): string {
  if (!item.listLane || item.listLane === PRINT_LANE) return PRINT_LANE
  return item.listLane
}

function byRank(items: OrderListItem[]): OrderListItem[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const left = a.item.listRank
      const right = b.item.listRank
      if (typeof left === 'number' && typeof right === 'number' && left !== right) return left - right
      if (typeof left === 'number') return -1
      if (typeof right === 'number') return 1
      return a.index - b.index
    })
    .map(row => row.item)
}

export function laneIdsFor(items: OrderListItem[], extra: OrderListDef[]): string[] {
  const ids = extra.map(list => list.id)
  if (!ids.includes(PRINT_LANE)) ids.unshift(PRINT_LANE)
  if (!ids.includes(FINAL_LANE)) ids.splice(ids.indexOf(PRINT_LANE) + 1, 0, FINAL_LANE)
  items.forEach(item => {
    const lane = laneKey(item)
    if (!ids.includes(lane)) ids.push(lane)
  })
  return ids
}

export function groupByLane(items: OrderListItem[], laneIds: string[]): Record<string, OrderListItem[]> {
  const groups: Record<string, OrderListItem[]> = {}
  laneIds.forEach(id => {
    groups[id] = []
  })
  items.forEach(item => {
    const lane = laneKey(item)
    if (!groups[lane]) groups[lane] = []
    groups[lane].push(item)
  })
  Object.keys(groups).forEach(id => {
    groups[id] = byRank(groups[id])
  })
  return groups
}

/** 한 건을 원하는 목록의 위치로 옮긴다. 자리가 그대로면 null */
export function moveOrder(
  items: OrderListItem[],
  id: string,
  lane: string,
  index: number,
  extra: OrderListDef[] = []
): OrderListItem[] | null {
  const laneIds = laneIdsFor(items, extra)
  if (!laneIds.includes(lane)) return null
  const groups = groupByLane(items, laneIds)
  const fromLane = laneIds.find(key => groups[key].some(item => item.id === id))
  if (!fromLane) return null
  const from = groups[fromLane]
  const fromIndex = from.findIndex(item => item.id === id)
  let toIndex = index
  if (fromLane === lane && fromIndex < toIndex) toIndex -= 1
  toIndex = Math.max(0, toIndex)
  if (fromLane === lane && fromIndex === toIndex) return null
  const moving = from[fromIndex]
  groups[fromLane] = from.filter(item => item.id !== id)
  const dest = groups[lane]
  dest.splice(Math.min(toIndex, dest.length), 0, moving)
  const ranked = new Map<string, OrderListItem>()
  laneIds.forEach(key => {
    groups[key].forEach((item, rank) => ranked.set(item.id, { ...item, listLane: key, listRank: rank }))
  })
  return items.map(item => ranked.get(item.id) ?? item)
}
