import type { PurchaseStatus } from './inventoryChecks'

export type ManageMode = 'quantity' | 'status'
export type MaterialOrderStatus = 'ordered' | 'partial' | 'received' | 'cancelled'
export type StockLogKind = 'in' | 'out' | 'set' | 'stocktake' | 'correct' | 'clear' | 'delta' | 'receive' | 'status' | 'order' | 'cancel'

export interface Supplier {
  id: string
  name: string
  phone: string
  contact: string
  url: string
  leadDays: number | null
  memo: string
  sortOrder: number
  active: boolean
  createdAt: string
  updatedAt: string
}

export interface Category {
  id: string
  name: string
  sortOrder: number
  active: boolean
  createdAt: string
  updatedAt: string
}

export interface MaterialOrder {
  id: string
  itemId: string
  itemName: string
  supplierId: string | null
  supplierName: string
  qtyOrdered: number
  qtyReceived: number
  unitPrice: number | null
  status: MaterialOrderStatus
  orderedAt: string
  expectedAt: string | null
  receivedAt: string | null
  note: string
  updatedAt: string
}

export interface StockLog {
  id: string
  itemId: string
  orderId: string | null
  requestKey: string
  kind: StockLogKind
  beforeQty: number | null
  afterQty: number | null
  note: string
  createdAt: string
}

export interface QtyItem {
  id: string
  manageMode: ManageMode
  qty: number | null
  purchaseStatus: PurchaseStatus
  lastCheckedAt: string | null
  updatedAt: string
}

export type QtyAction =
  | { kind: 'delta'; delta: number }
  | { kind: 'set'; qty: number }
  | { kind: 'in'; qty: number }
  | { kind: 'out'; qty: number }
  | { kind: 'stocktake'; qty: number }
  | { kind: 'correct'; qty: number }
  | { kind: 'clear' }

export type StockView =
  | { kind: 'all' }
  | { kind: 'group'; id: string }
  | { kind: 'supplier'; id: string }
  | { kind: 'category'; id: string }
  | { kind: 'status'; status: PurchaseStatus }

export interface ImportRow {
  name: string
  spec: string
  unit: string
  qty: number | null
  minQty: number | null
  location: string
  supplierName: string
  categoryName: string
  memo: string
  lastCheckedAt: string | null
  manageMode: ManageMode
}

interface PlanFail {
  error: string
}

interface PlanDuplicate {
  duplicate: true
}

const STATUS_RANK: Record<PurchaseStatus, number> = {
  order_now: 0,
  order_reserved: 1,
  ordering: 2,
  checked: 3,
  enough: 4,
}

function finite(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function seenKey(logs: { requestKey: string }[], requestKey: string): boolean {
  return logs.some(row => row.requestKey === requestKey)
}

function logOf(input: {
  itemId: string
  orderId: string | null
  requestKey: string
  kind: StockLogKind
  beforeQty: number | null
  afterQty: number | null
  note: string
  now: string
}): StockLog {
  return {
    id: `log_${input.requestKey}`,
    itemId: input.itemId,
    orderId: input.orderId,
    requestKey: input.requestKey,
    kind: input.kind,
    beforeQty: input.beforeQty,
    afterQty: input.afterQty,
    note: input.note,
    createdAt: input.now,
  }
}

export function qtyRequestKey(itemId: string, kind: string, amount: string, before: string): string {
  return ['qty', itemId, kind, amount, before].join('|')
}

/** 수량 관리 자재의 변경. 빈 수량을 0으로 바꾸지 않고, 음수로 내려가지 않는다. */
export function planQty(
  item: QtyItem,
  action: QtyAction,
  now: string,
  requestKey: string,
  logs: { requestKey: string }[],
): PlanFail | PlanDuplicate | { item: QtyItem; log: StockLog } {
  if (seenKey(logs, requestKey)) return { duplicate: true }
  if (item.manageMode === 'status') return { error: '상태 관리 자재는 수량을 바꾸지 않습니다.' }
  const before = item.qty
  let after: number | null = before
  if (action.kind === 'clear') {
    after = null
  } else if (action.kind === 'set' || action.kind === 'stocktake' || action.kind === 'correct') {
    if (!finite(action.qty) || action.qty < 0) return { error: '수량은 0 이상이어야 합니다.' }
    after = action.qty
  } else if (action.kind === 'in') {
    if (!finite(action.qty) || action.qty <= 0) return { error: '입고 수량은 0보다 커야 합니다.' }
    after = before == null ? action.qty : before + action.qty
  } else if (action.kind === 'out') {
    if (before == null) return { error: '현재 수량이 없습니다. 실사로 먼저 적으세요.' }
    if (!finite(action.qty) || action.qty <= 0) return { error: '출고 수량은 0보다 커야 합니다.' }
    if (before - action.qty < 0) return { error: '출고 수량이 현재 재고보다 많습니다.' }
    after = before - action.qty
  } else {
    if (before == null) return { error: '현재 수량이 없습니다. 실사로 먼저 적으세요.' }
    if (!finite(action.delta) || action.delta === 0) return { error: '변경 수량을 입력해 주세요.' }
    if (before + action.delta < 0) return { error: '재고가 0보다 작아집니다.' }
    after = before + action.delta
  }
  const next: QtyItem = {
    ...item,
    qty: after,
    updatedAt: now,
    lastCheckedAt: action.kind === 'stocktake' ? now : item.lastCheckedAt,
  }
  return {
    item: next,
    log: logOf({
      itemId: item.id,
      orderId: null,
      requestKey,
      kind: action.kind,
      beforeQty: before,
      afterQty: after,
      note: '',
      now,
    }),
  }
}

/** 상태만 바꾼다. 수량은 그대로다. */
export function planStatus(
  item: QtyItem,
  status: PurchaseStatus,
  now: string,
  requestKey: string,
  logs: { requestKey: string }[],
): PlanFail | PlanDuplicate | { item: QtyItem; log: StockLog } {
  if (seenKey(logs, requestKey)) return { duplicate: true }
  const next: QtyItem = {
    ...item,
    purchaseStatus: status,
    updatedAt: now,
    lastCheckedAt: status === 'checked' ? now : item.lastCheckedAt,
  }
  return {
    item: next,
    log: logOf({
      itemId: item.id,
      orderId: null,
      requestKey,
      kind: 'status',
      beforeQty: item.qty,
      afterQty: item.qty,
      note: status,
      now,
    }),
  }
}

export function planPlaceOrder(input: {
  item: QtyItem & { name: string }
  orders: MaterialOrder[]
  supplierId: string | null
  supplierName: string
  qty: number
  unitPrice: number | null
  expectedAt: string | null
  note: string
  now: string
  orderId: string
  requestKey: string
  logs: { requestKey: string }[]
}): PlanFail | PlanDuplicate | { item: QtyItem; order: MaterialOrder; log: StockLog } {
  if (seenKey(input.logs, input.requestKey)) return { duplicate: true }
  if (input.orders.some(order => order.itemId === input.item.id && (order.status === 'ordered' || order.status === 'partial'))) {
    return { error: '이미 발주 중인 자재입니다.' }
  }
  if (!finite(input.qty) || input.qty <= 0) return { error: '발주 수량은 0보다 커야 합니다.' }
  const order: MaterialOrder = {
    id: input.orderId,
    itemId: input.item.id,
    itemName: input.item.name,
    supplierId: input.supplierId,
    supplierName: input.supplierName,
    qtyOrdered: input.qty,
    qtyReceived: 0,
    unitPrice: finite(input.unitPrice) ? input.unitPrice : null,
    status: 'ordered',
    orderedAt: input.now,
    expectedAt: input.expectedAt,
    receivedAt: null,
    note: input.note,
    updatedAt: input.now,
  }
  return {
    item: { ...input.item, purchaseStatus: 'ordering', updatedAt: input.now },
    order,
    log: logOf({
      itemId: input.item.id,
      orderId: order.id,
      requestKey: input.requestKey,
      kind: 'order',
      beforeQty: input.item.qty,
      afterQty: input.item.qty,
      note: input.supplierName,
      now: input.now,
    }),
  }
}

export function planReceive(input: {
  item: QtyItem
  order: MaterialOrder
  qty: number
  now: string
  requestKey: string
  logs: { requestKey: string }[]
}): PlanFail | PlanDuplicate | { item: QtyItem; order: MaterialOrder; log: StockLog } {
  if (seenKey(input.logs, input.requestKey)) return { duplicate: true }
  if (input.order.status !== 'ordered' && input.order.status !== 'partial') return { error: '이미 끝난 발주입니다.' }
  if (!finite(input.qty) || input.qty <= 0) return { error: '입고 수량은 0보다 커야 합니다.' }
  if (input.order.qtyReceived + input.qty > input.order.qtyOrdered) return { error: '입고 수량이 발주 수량을 넘습니다.' }
  const received = input.order.qtyReceived + input.qty
  const done = received >= input.order.qtyOrdered
  const qty = input.item.manageMode === 'quantity'
    ? (input.item.qty == null ? input.qty : input.item.qty + input.qty)
    : input.item.qty
  return {
    item: {
      ...input.item,
      qty,
      purchaseStatus: done ? 'enough' : input.item.purchaseStatus,
      updatedAt: input.now,
    },
    order: {
      ...input.order,
      qtyReceived: received,
      status: done ? 'received' : 'partial',
      receivedAt: done ? input.now : input.order.receivedAt,
      updatedAt: input.now,
    },
    log: logOf({
      itemId: input.item.id,
      orderId: input.order.id,
      requestKey: input.requestKey,
      kind: 'receive',
      beforeQty: input.item.qty,
      afterQty: qty,
      note: done ? 'received' : 'partial',
      now: input.now,
    }),
  }
}

export function planCancelOrder(input: {
  item: QtyItem
  order: MaterialOrder
  now: string
  requestKey: string
  logs: { requestKey: string }[]
}): PlanFail | PlanDuplicate | { item: QtyItem; order: MaterialOrder; log: StockLog } {
  if (seenKey(input.logs, input.requestKey)) return { duplicate: true }
  if (input.order.status !== 'ordered' && input.order.status !== 'partial') return { error: '이미 끝난 발주입니다.' }
  return {
    item: {
      ...input.item,
      purchaseStatus: input.item.purchaseStatus === 'ordering' ? 'order_now' : input.item.purchaseStatus,
      updatedAt: input.now,
    },
    order: { ...input.order, status: 'cancelled', updatedAt: input.now },
    log: logOf({
      itemId: input.item.id,
      orderId: input.order.id,
      requestKey: input.requestKey,
      kind: 'cancel',
      beforeQty: input.item.qty,
      afterQty: input.item.qty,
      note: '',
      now: input.now,
    }),
  }
}

export function visibleMaterials<T extends {
  id: string
  name: string
  groupIds: string[]
  supplierId: string | null
  categoryId: string | null
  purchaseStatus: PurchaseStatus
}>(items: T[], view: StockView): T[] {
  const seen = new Set<string>()
  const list: T[] = []
  for (const item of items) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    if (view.kind === 'group' && !item.groupIds.includes(view.id)) continue
    if (view.kind === 'supplier' && item.supplierId !== view.id) continue
    if (view.kind === 'category' && item.categoryId !== view.id) continue
    if (view.kind === 'status' && item.purchaseStatus !== view.status) continue
    list.push(item)
  }
  return list.sort((a, b) => STATUS_RANK[a.purchaseStatus] - STATUS_RANK[b.purchaseStatus] || a.name.localeCompare(b.name, 'ko'))
}

export function supplierRollup<T extends {
  id: string
  supplierId: string | null
  purchaseStatus: PurchaseStatus
  unitPrice: number | null
  orderQty: number | null
}>(items: T[], supplierId: string): {
  orderNow: T[]
  nextMonth: T[]
  ordering: T[]
  estimatedAmount: number | null
  skippedPrice: number
} {
  const seen = new Set<string>()
  const mine: T[] = []
  for (const item of items) {
    if (item.supplierId !== supplierId || seen.has(item.id)) continue
    seen.add(item.id)
    mine.push(item)
  }
  const orderNow = mine.filter(item => item.purchaseStatus === 'order_now')
  const nextMonth = mine.filter(item => item.purchaseStatus === 'order_reserved')
  const ordering = mine.filter(item => item.purchaseStatus === 'ordering')
  let estimated = 0
  let priced = 0
  let skippedPrice = 0
  for (const item of [...orderNow, ...nextMonth]) {
    if (!finite(item.unitPrice) || !finite(item.orderQty)) {
      skippedPrice += 1
      continue
    }
    estimated += item.unitPrice * item.orderQty
    priced += 1
  }
  return { orderNow, nextMonth, ordering, estimatedAmount: priced > 0 ? estimated : null, skippedPrice }
}

export function isDelayed(order: Pick<MaterialOrder, 'status' | 'expectedAt'>, today: string): boolean {
  if (order.status !== 'ordered' && order.status !== 'partial') return false
  if (!order.expectedAt) return false
  return order.expectedAt.slice(0, 10) < today
}

export function averageCycleDays(orders: { orderedAt: string }[]): number | null {
  const times = orders.map(order => Date.parse(order.orderedAt)).filter(Number.isFinite).sort((a, b) => a - b)
  if (times.length < 2) return null
  let sum = 0
  for (let index = 1; index < times.length; index += 1) sum += (times[index] - times[index - 1]) / 86_400_000
  return Math.round((sum / (times.length - 1)) * 10) / 10
}

export function averageDeliveryDays(orders: Pick<MaterialOrder, 'status' | 'orderedAt' | 'receivedAt'>[]): number | null {
  const spans = orders.flatMap(order => {
    if (order.status !== 'received' || !order.receivedAt) return []
    const start = Date.parse(order.orderedAt)
    const end = Date.parse(order.receivedAt)
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return []
    return [(end - start) / 86_400_000]
  })
  if (spans.length === 0) return null
  const average = spans.reduce((sum, days) => sum + days, 0) / spans.length
  return Math.round(average * 10) / 10
}

export function materialKey(name: string, spec: string): string {
  return `${name.trim().toLocaleLowerCase('ko')}\n${spec.trim().toLocaleLowerCase('ko')}`
}

export function parseStockImport(raw: unknown): { rows: ImportRow[]; rejected: number; error: string | null } {
  let list: unknown[] = []
  if (Array.isArray(raw)) list = raw
  else if (raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)) list = (raw as { items: unknown[] }).items
  else return { rows: [], rejected: 0, error: '자재 목록 형식이 아닙니다.' }
  const rows: ImportRow[] = []
  let rejected = 0
  for (const entry of list) {
    const row = asImportRow(entry)
    if (row) rows.push(row)
    else rejected += 1
  }
  if (rows.length === 0) return { rows, rejected, error: '가져올 자재가 없습니다. 이름은 반드시 있어야 합니다.' }
  return { rows, rejected, error: null }
}

function asImportRow(entry: unknown): ImportRow | null {
  if (!entry || typeof entry !== 'object') return null
  const row = entry as Record<string, unknown>
  const name = text(row.name).trim()
  if (!name) return null
  return {
    name,
    spec: text(row.spec).trim(),
    unit: text(row.unit).trim(),
    qty: optionalNumber(row.qty),
    minQty: optionalNumber(row.minQty ?? row.min_qty),
    location: text(row.location).trim(),
    supplierName: text(row.supplierName ?? row.supplier).trim(),
    categoryName: text(row.categoryName ?? row.category).trim(),
    memo: text(row.memo ?? row.note).trim(),
    lastCheckedAt: text(row.lastCheckedAt ?? row.checkedAt).trim() || null,
    manageMode: row.manageMode === 'status' ? 'status' : 'quantity',
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function optionalNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const number = Number(value)
    return Number.isFinite(number) ? number : null
  }
  return null
}

export function previewImport(existing: { name: string; spec: string }[], rows: ImportRow[]): { fresh: ImportRow[]; duplicates: ImportRow[] } {
  const known = new Set(existing.map(item => materialKey(item.name, item.spec)))
  const fresh: ImportRow[] = []
  const duplicates: ImportRow[] = []
  for (const row of rows) {
    if (known.has(materialKey(row.name, row.spec))) duplicates.push(row)
    else fresh.push(row)
  }
  return { fresh, duplicates }
}

export function safeHttpUrl(value: string): string | null {
  try {
    const url = new URL(value.trim())
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.toString()
  } catch {
    return null
  }
  return null
}

export function formatWon(value: number): string {
  return `${new Intl.NumberFormat('ko-KR').format(Math.round(value))}원`
}

export function todayKey(date = new Date()): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

export function addDays(days: number, date = new Date()): string {
  const next = new Date(date)
  next.setDate(next.getDate() + days)
  return todayKey(next)
}

/** Asia/Seoul 기준 YYYY-MM-DD */
export function seoulDateKey(now: string | Date = new Date()): string {
  const date = typeof now === 'string' ? new Date(now) : now
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

/** Asia/Seoul 기준 다음 달 1일 */
export function seoulNextMonthFirst(now: string | Date = new Date()): string {
  const key = seoulDateKey(now)
  const [year, month] = key.split('-').map(Number)
  const nextYear = month === 12 ? year + 1 : year
  const nextMonth = month === 12 ? 1 : month + 1
  return `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`
}

/** min_qty null(미설정)과 0(명시)을 구분. null이면 자동 부족 판정 안 함. */
export function isBelowMinimum(item: {
  manageMode: ManageMode
  qty: number | null
  minQty: number | null
}): boolean {
  return item.manageMode === 'quantity' && item.minQty != null && item.qty != null && item.qty <= item.minQty
}

export type AutoRuleItem = {
  id: string
  manageMode: ManageMode
  qty: number | null
  minQty: number | null
  purchaseStatus: PurchaseStatus
  nextOrderDate: string | null
  lastCheckedAt: string | null
  updatedAt: string
}

/** 서버 apply_inventory_auto_rules 와 동일 규칙 (로컬·단위 테스트용). */
export function applyInventoryAutoRules(
  item: AutoRuleItem,
  now: string,
  opts?: { hasOpenOrder?: boolean },
): { item: AutoRuleItem; logs: StockLog[]; notice: string } {
  let next: AutoRuleItem = { ...item }
  const logs: StockLog[] = []
  let notice = ''
  const today = seoulDateKey(now)
  const hasOpen = opts?.hasOpenOrder ?? false

  if (
    next.purchaseStatus === 'order_reserved'
    && next.nextOrderDate
    && next.nextOrderDate <= today
    && !hasOpen
  ) {
    const before = next.purchaseStatus
    const requestKey = `auto|due|${next.id}|${next.nextOrderDate}|${now}`
    next = { ...next, purchaseStatus: 'order_now', updatedAt: now }
    logs.push(logOf({
      itemId: next.id,
      orderId: null,
      requestKey,
      kind: 'status',
      beforeQty: next.qty,
      afterQty: next.qty,
      note: `auto:due ${before}→order_now date=${item.nextOrderDate}`,
      now,
    }))
    notice = '예약 주문일이 되어 바로 주문으로 바꿨습니다.'
  }

  if (isBelowMinimum(next) && next.purchaseStatus === 'enough') {
    const before = next.purchaseStatus
    const requestKey = `auto|min|${next.id}|${next.qty}|${next.minQty}|${now}`
    next = { ...next, purchaseStatus: 'order_now', updatedAt: now }
    logs.push(logOf({
      itemId: next.id,
      orderId: null,
      requestKey,
      kind: 'status',
      beforeQty: next.qty,
      afterQty: next.qty,
      note: `auto:min ${before}→order_now qty=${next.qty} min=${next.minQty}`,
      now,
    }))
    notice = '최소 재고 이하라 바로 주문으로 바꿨습니다.'
  }

  return { item: next, logs, notice }
}

/** 다음 달 초 주문 진입 시 예약일. 직접 지정 > 기존 예약 유지 > 다음 달 1일. */
export function resolveReservedOrderDate(input: {
  nextStatus: PurchaseStatus
  prevStatus: PurchaseStatus
  explicitDate?: string | null
  prevDate: string | null
  now: string
}): string | null {
  if (input.nextStatus !== 'order_reserved') return input.prevDate
  if (input.explicitDate) return input.explicitDate
  if (input.prevStatus === 'order_reserved' && input.prevDate) return input.prevDate
  return seoulNextMonthFirst(input.now)
}
