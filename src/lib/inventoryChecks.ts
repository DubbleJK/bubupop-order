import { ORDER_TYPE_LABELS } from './orderFormat'
import type { OrderBlock, OrderListItem, OrderType, TshirtItem } from '../types'

/** 발주서에 실제로 있는 시점만 쓴다. 작업 확정 상태는 없다. */
export type CheckTrigger = 'save' | 'complete'

export type PurchaseStatus = 'enough' | 'order_now' | 'order_reserved' | 'ordering' | 'checked'

/** required: 단위가 같아야 맞다. numeric: 관리자가 발주서에 단위가 없어도 숫자 비교를 허용한다. */
export type UnitMode = 'required' | 'numeric'

export const PURCHASE_STATUS_LABEL: Record<PurchaseStatus, string> = {
  enough: '충분',
  order_now: '바로 주문',
  order_reserved: '다음 달 초 주문',
  ordering: '발주중',
  checked: '재고 확인완료',
}

export type CheckStatus = 'pending' | 'checked' | 'cancelled'

export interface CheckRule {
  id: string
  name: string
  productId: string | null
  productKeyword: string | null
  groupId: string
  itemId: string | null
  minimumQuantity: number | null
  quantityUnit: string | null
  unitMode: UnitMode
  triggerEvent: CheckTrigger
  isActive: boolean
  createdAt: string
  updatedAt: string
}

export interface CheckHistoryEntry {
  status: CheckStatus
  checkedAt: string | null
  checkedBy: string | null
  memo: string
  at: string
}

export interface CheckRequest {
  id: string
  sourceOrderId: string
  sourceOrderLineId: string | null
  lineKey: string
  ruleId: string
  groupId: string
  itemId: string | null
  productName: string
  orderedQuantity: number | null
  quantityUnit: string | null
  status: CheckStatus
  checkedAt: string | null
  checkedBy: string | null
  memo: string
  fingerprint: string
  history: CheckHistoryEntry[]
  createdAt: string
  updatedAt: string
}

export interface OrderLine {
  lineKey: string
  productId: OrderType
  productName: string
  detail: string
  quantity: number | null
  /** 발주서 줄에는 단위가 없다. 규칙 단위와 다르면 맞추지 않는다. */
  unit: string | null
}

export interface StockTabAlert {
  tone: 'default' | 'urgent' | 'reserved'
  count: number
}

const PRODUCT_IDS = new Set<string>(Object.keys(ORDER_TYPE_LABELS))

export function isProductId(value: string): value is OrderType {
  return PRODUCT_IDS.has(value)
}

function positive(value: number | undefined): number | null {
  return typeof value === 'number' && value > 0 ? value : null
}

function tshirtQuantity(item: TshirtItem): number | null {
  if (item.sizeMemo?.trim()) return null
  const adult = Object.values(item.sizes ?? {}).reduce((sum, qty) => sum + (qty > 0 ? qty : 0), 0)
  const extra = (item.kidsSizes ?? []).reduce((sum, entry) => sum + (entry.quantity > 0 ? entry.quantity : 0), 0)
  const total = adult + extra
  return total > 0 ? total : null
}

function tshirtDetail(item: TshirtItem): string {
  const type = item.shirtType === '그외' ? item.shirtTypeOther?.trim() || '그외' : item.shirtType?.trim() || ''
  const color = item.color === '그외' ? item.colorOther?.trim() || '그외' : item.color?.trim() || ''
  const size = item.sizeMemo?.trim() || ''
  return [type, color, size].filter(Boolean).join(' ')
}

/** 수량과 무관한 줄 식별. 발주서에는 줄 id가 없어서 품목과 규격으로 가른다. */
export function orderLines(order: OrderListItem): OrderLine[] {
  const lines: OrderLine[] = []
  const seen = new Map<string, number>()
  const push = (productId: OrderType, detail: string, quantity: number | null) => {
    const identity = `${productId}:${detail}`
    const occurrence = seen.get(identity) ?? 0
    seen.set(identity, occurrence + 1)
    lines.push({
      lineKey: `${identity}:${occurrence}`,
      productId,
      productName: ORDER_TYPE_LABELS[productId],
      detail,
      quantity,
      unit: null,
    })
  }
  for (const block of order.orderBlocks ?? []) addBlock(block, push)
  return lines
}

function addBlock(block: OrderBlock, push: (productId: OrderType, detail: string, quantity: number | null) => void) {
  if (block.orderType === 'pop') {
    for (const item of block.popItems ?? []) {
      const detail = item.customProductName?.trim() || item.size?.trim() || ''
      push('pop', detail, positive(item.quantity))
    }
  } else if (block.orderType === 'sticker') {
    for (const item of block.stickerItems ?? []) {
      const detail = [item.material, item.width, item.height].map(part => part?.trim() || '').filter(Boolean).join(' ')
      push('sticker', detail, positive(item.quantity))
    }
  } else if (block.orderType === 'dtf') {
    for (const item of block.dtfItems ?? []) push('dtf', item.size?.trim() || '', positive(item.quantity))
  } else if (block.orderType === 'uv') {
    for (const item of block.uvItems ?? []) push('uv', item.size?.trim() || '', positive(item.quantity))
  } else if (block.orderType === 'businesscard' || block.orderType === 'banner') {
    for (const item of block.cardBannerItems ?? []) push(block.orderType, item.size?.trim() || '', positive(item.quantity))
  } else if (block.orderType === 'tshirt' && block.tshirtItem) {
    push('tshirt', tshirtDetail(block.tshirtItem), tshirtQuantity(block.tshirtItem))
  } else if (block.orderType === 'expense' && block.expenseItem) {
    push('expense', block.expenseItem.content.trim(), null)
  }
}

export function lineFingerprint(line: Pick<OrderLine, 'productName' | 'detail' | 'quantity' | 'unit'>): string {
  return [line.productName, line.detail, line.quantity ?? '', line.unit ?? ''].join('|')
}

/** 품목 id가 있으면 키워드보다 우선한다. 단위가 다르면 환산하지 않는다. */
export function ruleMatches(rule: CheckRule, line: OrderLine): boolean {
  if (!rule.isActive) return false
  const productId = rule.productId?.trim() || ''
  const keyword = rule.productKeyword?.trim() || ''
  if (productId) {
    if (line.productId !== productId) return false
  } else if (keyword) {
    const haystack = `${line.productName} ${line.detail}`.toLocaleLowerCase('ko')
    if (!haystack.includes(keyword.toLocaleLowerCase('ko'))) return false
  } else {
    return false
  }
  if (!unitsAllow(rule, line)) return false
  if (rule.minimumQuantity == null) return true
  if (line.quantity == null) return false
  return line.quantity >= rule.minimumQuantity
}

function unitsAllow(rule: CheckRule, line: OrderLine): boolean {
  const ruleUnit = rule.quantityUnit?.trim() || ''
  const lineUnit = line.unit?.trim() || ''
  if (ruleUnit === lineUnit) return true
  if (!lineUnit && rule.unitMode === 'numeric') return true
  return false
}

/** 규칙이 발주서 줄에 적용되지 않는 이유를 관리 화면에 보여 준다. */
export function explainRule(rule: CheckRule): string {
  const unit = rule.quantityUnit?.trim() || ''
  if (rule.unitMode === 'numeric') {
    return '관리자가 숫자 비교로 지정했습니다. 발주서 줄에 단위가 없어도 수량을 비교하고, 다른 단위로 환산하지 않습니다.'
  }
  if (unit) {
    return `단위가 ${unit}인 발주서 줄에만 적용됩니다. 발주서 줄에 단위가 없으면 이 조건은 맞지 않습니다. 숫자만 비교하려면 비교 방식을 숫자 비교로 바꾸세요.`
  }
  return '단위를 비워 두어 발주서의 수량 숫자와 비교합니다. 단위를 환산하지 않습니다.'
}

export function requestId(orderId: string, ruleId: string, lineKey: string): string {
  let hash = 2166136261
  const text = `${orderId}\n${ruleId}\n${lineKey}`
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return `chk_${(hash >>> 0).toString(36)}`
}

export function checkPhrase(row: Pick<CheckRequest, 'productName' | 'orderedQuantity' | 'quantityUnit'>): string {
  const amount = row.orderedQuantity == null ? '' : ` ${trimNumber(row.orderedQuantity)}${row.quantityUnit ?? ''}`
  return `${row.productName}${amount} 주문 — 재고 확인 필요`
}

function trimNumber(value: number): string {
  return String(Math.round(value * 1000) / 1000)
}

function snapshotHistory(row: CheckRequest, now: string): CheckHistoryEntry[] {
  if (row.status === 'pending' && !row.checkedAt) return row.history
  return [
    ...row.history,
    { status: row.status, checkedAt: row.checkedAt, checkedBy: row.checkedBy, memo: row.memo, at: now },
  ]
}

function sameLink(row: CheckRequest, rule: CheckRule): boolean {
  return row.groupId === rule.groupId && (row.itemId ?? null) === (rule.itemId ?? null)
}

/**
 * 같은 발주서·규칙·줄을 다시 만들지 않는다.
 * 수량이나 품목이 바뀌면 확인된 요청을 다시 미확인으로 되돌리고, 이전 확인은 history에 남긴다.
 * 발주서 행은 지우지 않는다.
 */
export function reconcileOrderChecks(input: {
  order: OrderListItem
  rules: CheckRule[]
  existing: CheckRequest[]
  event: CheckTrigger | 'delete'
  now: string
}): CheckRequest[] {
  const mine = input.existing.filter(row => row.sourceOrderId === input.order.id)
  if (input.event === 'delete') {
    return mine
      .filter(row => row.status === 'pending')
      .map(row => ({ ...row, status: 'cancelled' as const, updatedAt: input.now }))
  }
  const lines = orderLines(input.order)
  const lineByKey = new Map(lines.map(line => [line.lineKey, line]))
  const rulesById = new Map(input.rules.map(rule => [rule.id, rule]))
  const wanted = new Map<string, { rule: CheckRule; line: OrderLine }>()
  for (const rule of input.rules) {
    if (!rule.isActive || rule.triggerEvent !== input.event) continue
    for (const line of lines) {
      if (!ruleMatches(rule, line)) continue
      wanted.set(`${rule.id}::${line.lineKey}`, { rule, line })
    }
  }
  const changes: CheckRequest[] = []
  const seen = new Set<string>()
  for (const [pair, match] of wanted) {
    seen.add(pair)
    const current = mine.find(row => row.ruleId === match.rule.id && row.lineKey === match.line.lineKey)
    const next = current ? alignRequest(current, match.rule, match.line, input.now) : createRequest(input.order.id, match.rule, match.line, input.now)
    if (next && (!current || !sameRequest(current, next))) changes.push(next)
  }
  for (const row of mine) {
    const pair = `${row.ruleId}::${row.lineKey}`
    if (seen.has(pair)) continue
    const rule = rulesById.get(row.ruleId)
    const line = lineByKey.get(row.lineKey)
    if (line && row.fingerprint !== lineFingerprint(line) && row.status !== 'cancelled') {
      const rebound = alignRequest(row, rule ?? ruleFromRow(row), line, input.now)
      if (rebound && !sameRequest(row, rebound)) changes.push(rebound)
      continue
    }
    if (rule?.triggerEvent === input.event && row.status === 'pending') {
      changes.push({ ...row, status: 'cancelled', updatedAt: input.now })
    }
  }
  return changes
}

function ruleFromRow(row: CheckRequest): CheckRule {
  return {
    id: row.ruleId,
    name: '',
    productId: null,
    productKeyword: null,
    groupId: row.groupId,
    itemId: row.itemId,
    minimumQuantity: null,
    quantityUnit: row.quantityUnit,
    unitMode: 'required',
    triggerEvent: 'save',
    isActive: true,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function createRequest(orderId: string, rule: CheckRule, line: OrderLine, now: string): CheckRequest {
  return {
    id: requestId(orderId, rule.id, line.lineKey),
    sourceOrderId: orderId,
    sourceOrderLineId: line.lineKey,
    lineKey: line.lineKey,
    ruleId: rule.id,
    groupId: rule.groupId,
    itemId: rule.itemId,
    productName: line.productName,
    orderedQuantity: line.quantity,
    quantityUnit: line.unit,
    status: 'pending',
    checkedAt: null,
    checkedBy: null,
    memo: '',
    fingerprint: lineFingerprint(line),
    history: [],
    createdAt: now,
    updatedAt: now,
  }
}

function alignRequest(row: CheckRequest, rule: CheckRule, line: OrderLine, now: string): CheckRequest | null {
  const fingerprint = lineFingerprint(line)
  const contentSame = row.fingerprint === fingerprint
  const linkSame = sameLink(row, rule)
  if (contentSame && linkSame && row.status !== 'cancelled') return null
  if (contentSame && row.status !== 'cancelled') {
    return { ...row, groupId: rule.groupId, itemId: rule.itemId, updatedAt: now }
  }
  const wasSettled = row.status !== 'pending'
  return {
    ...row,
    groupId: rule.groupId,
    itemId: rule.itemId,
    productName: line.productName,
    orderedQuantity: line.quantity,
    quantityUnit: line.unit,
    status: 'pending',
    checkedAt: null,
    checkedBy: null,
    memo: wasSettled ? '' : row.memo,
    fingerprint,
    history: wasSettled ? snapshotHistory(row, now) : row.history,
    updatedAt: now,
  }
}

function sameRequest(left: CheckRequest, right: CheckRequest): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

/** 확인완료는 수량 필드를 받지 않는다. */
export function markChecked(row: CheckRequest, now: string, memo: string, checkedBy: string | null): CheckRequest {
  return {
    ...row,
    status: 'checked',
    checkedAt: now,
    checkedBy,
    memo,
    updatedAt: now,
  }
}

export function undoCheck(row: CheckRequest, now: string): CheckRequest {
  return {
    ...row,
    status: 'pending',
    checkedAt: null,
    checkedBy: null,
    history: row.status === 'checked' ? snapshotHistory(row, now) : row.history,
    updatedAt: now,
  }
}

/** 여러 그룹에 속한 같은 자재는 한 번만 센다. 바로 주문이 예약 주문보다 우선한다. */
export function stockTabAlert(items: { id: string; purchaseStatus: PurchaseStatus }[]): StockTabAlert {
  const seen = new Set<string>()
  let urgent = 0
  let reserved = 0
  for (const item of items) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    if (item.purchaseStatus === 'order_now') urgent += 1
    else if (item.purchaseStatus === 'order_reserved') reserved += 1
  }
  if (urgent > 0) return { tone: 'urgent', count: urgent }
  if (reserved > 0) return { tone: 'reserved', count: reserved }
  return { tone: 'default', count: 0 }
}

export function pendingCount(requests: CheckRequest[], groupId = ''): number {
  return requests.filter(row => row.status === 'pending' && (!groupId || row.groupId === groupId)).length
}
