import type { OrderListItem } from '../types'
import {
  applyInventoryAutoRules,
  isBelowMinimum,
  planCancelOrder,
  planPlaceOrder,
  planQty,
  planReceive,
  planStatus,
  resolveReservedOrderDate,
  type Category,
  type MaterialOrder,
  type MaterialOrderStatus,
  type QtyAction,
  type StockLog,
  type StockLogKind,
  type Supplier,
} from './inventoryOps'
import { supabase } from './supabase'
import {
  reconcileOrderChecks,
  type CheckHistoryEntry,
  type CheckRequest,
  type CheckRule,
  type CheckStatus,
  type CheckTrigger,
  type PurchaseStatus,
  type UnitMode,
} from './inventoryChecks'
import type { ManageMode } from './inventoryOps'

export interface StockGroup {
  id: string
  name: string
  icon: string
  color: string
  sortOrder: number
  active: boolean
  createdAt: string
  updatedAt: string
}

export interface StockItem {
  id: string
  name: string
  spec: string
  location: string
  categoryId: string | null
  groupIds: string[]
  supplierId: string | null
  manageMode: ManageMode
  qty: number | null
  minQty: number | null
  orderQty: number | null
  unit: string
  unitPrice: number | null
  leadDays: number | null
  nextOrderDate: string | null
  lastCheckedAt: string | null
  memo: string
  purchaseStatus: PurchaseStatus
  updatedAt: string
}

export interface InventorySnapshot {
  groups: StockGroup[]
  items: StockItem[]
  suppliers: Supplier[]
  categories: Category[]
  orders: MaterialOrder[]
  logs: StockLog[]
  rules: CheckRule[]
  requests: CheckRequest[]
  missing: boolean
  localOnly: boolean
  error: boolean
  authExpired: boolean
}

export const emptyInventory = (): InventorySnapshot => ({
  groups: [],
  items: [],
  suppliers: [],
  categories: [],
  orders: [],
  logs: [],
  rules: [],
  requests: [],
  missing: false,
  localOnly: !supabase,
  error: false,
  authExpired: false,
})

const LOCAL_KEY = 'bubupop-inventory-v1'
const STATUSES: PurchaseStatus[] = ['enough', 'order_now', 'order_reserved', 'ordering', 'checked']
const CHECKS: CheckStatus[] = ['pending', 'checked', 'cancelled']
const ORDER_STATUSES: MaterialOrderStatus[] = ['ordered', 'partial', 'received', 'cancelled']
const LOG_KINDS: StockLogKind[] = ['in', 'out', 'set', 'stocktake', 'correct', 'clear', 'delta', 'receive', 'status', 'order', 'cancel']

export type SyncResult = 'ok' | 'missing' | 'error'
export type ActionResult = { result: SyncResult | 'duplicate'; message: string; failedIds?: string[] }

function isMissing(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false
  const text = `${error.code ?? ''} ${error.message ?? ''}`
  return text.includes('PGRST205') || text.includes('PGRST204') || text.includes('PGRST202') || text.includes('42P01') || text.includes('42703') || text.includes('schema cache') || text.includes('does not exist')
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const number = Number(value)
    return Number.isFinite(number) ? number : null
  }
  return null
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function nowIso(): string {
  return new Date().toISOString()
}

export function newStockId(prefix: string): string {
  const cryptoRef = globalThis.crypto
  const id = cryptoRef?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  return `${prefix}_${id}`
}

export function readBrowserStock(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null')
  } catch {
    return null
  }
}

interface LocalStore {
  groups: StockGroup[]
  items: StockItem[]
  suppliers: Supplier[]
  categories: Category[]
  orders: MaterialOrder[]
  logs: StockLog[]
  rules: CheckRule[]
  requests: CheckRequest[]
}

function blankStore(): LocalStore {
  return { groups: [], items: [], suppliers: [], categories: [], orders: [], logs: [], rules: [], requests: [] }
}

function readLocal(): LocalStore {
  try {
    const raw = JSON.parse(localStorage.getItem(LOCAL_KEY) || '') as Record<string, unknown>
    return {
      groups: Array.isArray(raw.groups) ? raw.groups.flatMap(row => { const group = asGroup(row); return group ? [group] : [] }) : [],
      items: Array.isArray(raw.items) ? raw.items.flatMap(row => { const item = asItem(row); return item ? [item] : [] }) : [],
      suppliers: Array.isArray(raw.suppliers) ? raw.suppliers.flatMap(row => { const supplier = asSupplier(row); return supplier ? [supplier] : [] }) : [],
      categories: Array.isArray(raw.categories) ? raw.categories.flatMap(row => { const category = asCategory(row); return category ? [category] : [] }) : [],
      orders: Array.isArray(raw.orders) ? raw.orders.flatMap(row => { const order = asOrder(row); return order ? [order] : [] }) : [],
      logs: Array.isArray(raw.logs) ? raw.logs.flatMap(row => { const log = asLog(row); return log ? [log] : [] }) : [],
      rules: Array.isArray(raw.rules) ? raw.rules.flatMap(row => { const rule = asRule(row); return rule ? [rule] : [] }) : [],
      requests: Array.isArray(raw.requests) ? raw.requests.flatMap(row => { const request = asRequest(row); return request ? [request] : [] }) : [],
    }
  } catch {
    return blankStore()
  }
}

function writeLocal(store: LocalStore): void {
  localStorage.setItem(LOCAL_KEY, JSON.stringify(store))
}

function asGroup(value: unknown): StockGroup | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  if (typeof row.id !== 'string' || typeof row.name !== 'string') return null
  return {
    id: row.id,
    name: row.name,
    icon: asText(row.icon),
    color: asText(row.color),
    sortOrder: asNumber(row.sortOrder) ?? 0,
    active: row.active !== false,
    createdAt: asText(row.createdAt) || nowIso(),
    updatedAt: asText(row.updatedAt) || nowIso(),
  }
}

function asItem(value: unknown): StockItem | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  if (typeof row.id !== 'string' || typeof row.name !== 'string') return null
  return {
    id: row.id,
    name: row.name,
    spec: asText(row.spec),
    location: asText(row.location),
    categoryId: asText(row.categoryId) || null,
    groupIds: Array.isArray(row.groupIds) ? row.groupIds.filter((id): id is string => typeof id === 'string') : [],
    supplierId: asText(row.supplierId) || null,
    manageMode: row.manageMode === 'status' ? 'status' : 'quantity',
    qty: asNumber(row.qty),
    minQty: asNumber(row.minQty),
    orderQty: asNumber(row.orderQty),
    unit: asText(row.unit),
    unitPrice: asNumber(row.unitPrice),
    leadDays: asNumber(row.leadDays),
    nextOrderDate: asText(row.nextOrderDate) || null,
    lastCheckedAt: asText(row.lastCheckedAt) || null,
    memo: asText(row.memo),
    purchaseStatus: STATUSES.includes(row.purchaseStatus as PurchaseStatus) ? row.purchaseStatus as PurchaseStatus : 'enough',
    updatedAt: asText(row.updatedAt) || nowIso(),
  }
}

function asSupplier(value: unknown): Supplier | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  if (typeof row.id !== 'string' || typeof row.name !== 'string') return null
  return {
    id: row.id,
    name: row.name,
    phone: asText(row.phone),
    contact: asText(row.contact),
    url: asText(row.url),
    leadDays: asNumber(row.leadDays),
    memo: asText(row.memo),
    sortOrder: asNumber(row.sortOrder) ?? 0,
    active: row.active !== false,
    createdAt: asText(row.createdAt) || nowIso(),
    updatedAt: asText(row.updatedAt) || nowIso(),
  }
}

function asCategory(value: unknown): Category | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  if (typeof row.id !== 'string' || typeof row.name !== 'string') return null
  return {
    id: row.id,
    name: row.name,
    sortOrder: asNumber(row.sortOrder) ?? 0,
    active: row.active !== false,
    createdAt: asText(row.createdAt) || nowIso(),
    updatedAt: asText(row.updatedAt) || nowIso(),
  }
}

function asOrder(value: unknown): MaterialOrder | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  if (typeof row.id !== 'string' || typeof row.itemId !== 'string') return null
  const status = ORDER_STATUSES.includes(row.status as MaterialOrderStatus) ? row.status as MaterialOrderStatus : null
  if (!status) return null
  const qtyOrdered = asNumber(row.qtyOrdered)
  if (qtyOrdered == null) return null
  return {
    id: row.id,
    itemId: row.itemId,
    itemName: asText(row.itemName),
    supplierId: asText(row.supplierId) || null,
    supplierName: asText(row.supplierName),
    qtyOrdered,
    qtyReceived: asNumber(row.qtyReceived) ?? 0,
    unitPrice: asNumber(row.unitPrice),
    status,
    orderedAt: asText(row.orderedAt) || nowIso(),
    expectedAt: asText(row.expectedAt) || null,
    receivedAt: asText(row.receivedAt) || null,
    note: asText(row.note),
    updatedAt: asText(row.updatedAt) || nowIso(),
  }
}

function asLog(value: unknown): StockLog | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  if (typeof row.id !== 'string' || typeof row.itemId !== 'string' || typeof row.requestKey !== 'string') return null
  const kind = LOG_KINDS.includes(row.kind as StockLogKind) ? row.kind as StockLogKind : null
  if (!kind) return null
  return {
    id: row.id,
    itemId: row.itemId,
    orderId: asText(row.orderId) || null,
    requestKey: row.requestKey,
    kind,
    beforeQty: asNumber(row.beforeQty),
    afterQty: asNumber(row.afterQty),
    note: asText(row.note),
    createdAt: asText(row.createdAt) || nowIso(),
  }
}

function asRule(value: unknown): CheckRule | null {
  if (!value || typeof value !== 'object') return null
  const row = value as CheckRule
  if (typeof row.id !== 'string' || typeof row.groupId !== 'string') return null
  if (row.triggerEvent !== 'save' && row.triggerEvent !== 'complete') return null
  return { ...row, unitMode: row.unitMode === 'numeric' ? 'numeric' : 'required' }
}

function asRequest(value: unknown): CheckRequest | null {
  if (!value || typeof value !== 'object') return null
  const row = value as CheckRequest
  if (typeof row.id !== 'string' || typeof row.sourceOrderId !== 'string') return null
  return row
}

function mapRule(row: Record<string, unknown>): CheckRule | null {
  const trigger = row.trigger_event
  if (trigger !== 'save' && trigger !== 'complete') return null
  if (typeof row.id !== 'string' || typeof row.name !== 'string' || typeof row.group_id !== 'string') return null
  const unitMode: UnitMode = row.unit_mode === 'numeric' ? 'numeric' : 'required'
  return {
    id: row.id,
    name: row.name,
    productId: asText(row.product_id) || null,
    productKeyword: asText(row.product_keyword) || null,
    groupId: row.group_id,
    itemId: asText(row.item_id) || null,
    minimumQuantity: asNumber(row.minimum_quantity),
    quantityUnit: asText(row.quantity_unit) || null,
    unitMode,
    triggerEvent: trigger,
    isActive: row.is_active !== false,
    createdAt: asText(row.created_at) || nowIso(),
    updatedAt: asText(row.updated_at) || nowIso(),
  }
}

function mapHistory(value: unknown): CheckHistoryEntry[] {
  if (!Array.isArray(value)) return []
  return value.flatMap(entry => {
    if (!entry || typeof entry !== 'object') return []
    const row = entry as Record<string, unknown>
    const status = CHECKS.includes(row.status as CheckStatus) ? (row.status as CheckStatus) : 'checked'
    return [{
      status,
      checkedAt: asText(row.checkedAt) || null,
      checkedBy: asText(row.checkedBy) || null,
      memo: asText(row.memo),
      at: asText(row.at) || nowIso(),
    }]
  })
}

function mapRequest(row: Record<string, unknown>): CheckRequest | null {
  if (typeof row.id !== 'string' || typeof row.source_order_id !== 'string') return null
  if (typeof row.rule_id !== 'string' || typeof row.group_id !== 'string') return null
  const status = CHECKS.includes(row.status as CheckStatus) ? (row.status as CheckStatus) : null
  if (!status) return null
  const lineKey = asText(row.line_key) || asText(row.source_order_line_id)
  if (!lineKey) return null
  return {
    id: row.id,
    sourceOrderId: row.source_order_id,
    sourceOrderLineId: asText(row.source_order_line_id) || lineKey,
    lineKey,
    ruleId: row.rule_id,
    groupId: row.group_id,
    itemId: asText(row.item_id) || null,
    productName: asText(row.product_name) || '품목',
    orderedQuantity: asNumber(row.ordered_quantity),
    quantityUnit: asText(row.quantity_unit) || null,
    status,
    checkedAt: asText(row.checked_at) || null,
    checkedBy: asText(row.checked_by) || null,
    memo: asText(row.memo),
    fingerprint: asText(row.fingerprint),
    history: mapHistory(row.history),
    createdAt: asText(row.created_at) || nowIso(),
    updatedAt: asText(row.updated_at) || nowIso(),
  }
}

function requestRow(row: CheckRequest): Record<string, unknown> {
  return {
    id: row.id,
    source_order_id: row.sourceOrderId,
    source_order_line_id: row.sourceOrderLineId,
    line_key: row.lineKey,
    rule_id: row.ruleId,
    group_id: row.groupId,
    item_id: row.itemId,
    product_name: row.productName,
    ordered_quantity: row.orderedQuantity,
    quantity_unit: row.quantityUnit,
    status: row.status,
    checked_at: row.checkedAt,
    checked_by: row.checkedBy,
    memo: row.memo,
    fingerprint: row.fingerprint,
    history: row.history,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  }
}

function ruleRow(rule: CheckRule): Record<string, unknown> {
  return {
    id: rule.id,
    name: rule.name,
    product_id: rule.productId,
    product_keyword: rule.productKeyword,
    group_id: rule.groupId,
    item_id: rule.itemId,
    minimum_quantity: rule.minimumQuantity,
    quantity_unit: rule.quantityUnit,
    unit_mode: rule.unitMode === 'numeric' ? 'numeric' : 'required',
    trigger_event: rule.triggerEvent,
    is_active: rule.isActive,
    created_at: rule.createdAt,
    updated_at: rule.updatedAt,
  }
}

function mapDbGroup(row: Record<string, unknown>): StockGroup | null {
  if (typeof row.id !== 'string' || typeof row.name !== 'string') return null
  return {
    id: row.id,
    name: row.name,
    icon: asText(row.icon),
    color: asText(row.color),
    sortOrder: asNumber(row.sort_order) ?? 0,
    active: row.active !== false,
    createdAt: asText(row.created_at),
    updatedAt: asText(row.updated_at),
  }
}

function mapDbItem(row: Record<string, unknown>, groupIds: string[]): StockItem | null {
  if (typeof row.id !== 'string' || typeof row.name !== 'string') return null
  const status = STATUSES.includes(row.purchase_status as PurchaseStatus) ? row.purchase_status as PurchaseStatus : 'enough'
  return {
    id: row.id,
    name: row.name,
    spec: asText(row.spec),
    location: asText(row.location),
    categoryId: asText(row.category_id) || null,
    groupIds,
    supplierId: asText(row.supplier_id) || null,
    manageMode: row.manage_mode === 'status' ? 'status' : 'quantity',
    qty: asNumber(row.qty),
    minQty: asNumber(row.min_qty),
    orderQty: asNumber(row.order_qty),
    unit: asText(row.unit),
    unitPrice: asNumber(row.unit_price),
    leadDays: asNumber(row.lead_days),
    nextOrderDate: asText(row.next_order_date) || null,
    lastCheckedAt: asText(row.last_checked_at) || null,
    memo: asText(row.memo),
    purchaseStatus: status,
    updatedAt: asText(row.updated_at),
  }
}

function mapDbSupplier(row: Record<string, unknown>): Supplier | null {
  if (typeof row.id !== 'string' || typeof row.name !== 'string') return null
  return {
    id: row.id,
    name: row.name,
    phone: asText(row.phone),
    contact: asText(row.contact),
    url: asText(row.url),
    leadDays: asNumber(row.lead_days),
    memo: asText(row.memo),
    sortOrder: asNumber(row.sort_order) ?? 0,
    active: row.active !== false,
    createdAt: asText(row.created_at),
    updatedAt: asText(row.updated_at),
  }
}

function mapDbCategory(row: Record<string, unknown>): Category | null {
  if (typeof row.id !== 'string' || typeof row.name !== 'string') return null
  return {
    id: row.id,
    name: row.name,
    sortOrder: asNumber(row.sort_order) ?? 0,
    active: row.active !== false,
    createdAt: asText(row.created_at),
    updatedAt: asText(row.updated_at),
  }
}

function mapDbOrder(row: Record<string, unknown>): MaterialOrder | null {
  if (typeof row.id !== 'string' || typeof row.item_id !== 'string') return null
  const status = ORDER_STATUSES.includes(row.status as MaterialOrderStatus) ? row.status as MaterialOrderStatus : null
  const qtyOrdered = asNumber(row.qty_ordered)
  if (!status || qtyOrdered == null) return null
  return {
    id: row.id,
    itemId: row.item_id,
    itemName: asText(row.item_name),
    supplierId: asText(row.supplier_id) || null,
    supplierName: asText(row.supplier_name),
    qtyOrdered,
    qtyReceived: asNumber(row.qty_received) ?? 0,
    unitPrice: asNumber(row.unit_price),
    status,
    orderedAt: asText(row.ordered_at),
    expectedAt: asText(row.expected_at) || null,
    receivedAt: asText(row.received_at) || null,
    note: asText(row.note),
    updatedAt: asText(row.updated_at),
  }
}

function mapDbLog(row: Record<string, unknown>): StockLog | null {
  if (typeof row.id !== 'string' || typeof row.item_id !== 'string' || typeof row.request_key !== 'string') return null
  const kind = LOG_KINDS.includes(row.kind as StockLogKind) ? row.kind as StockLogKind : null
  if (!kind) return null
  return {
    id: row.id,
    itemId: row.item_id,
    orderId: asText(row.order_id) || null,
    requestKey: row.request_key,
    kind,
    beforeQty: asNumber(row.before_qty),
    afterQty: asNumber(row.after_qty),
    note: asText(row.note),
    createdAt: asText(row.created_at),
  }
}

function itemRow(item: StockItem): Record<string, unknown> {
  return {
    id: item.id,
    name: item.name,
    spec: item.spec,
    unit: item.unit,
    qty: item.qty,
    min_qty: item.minQty,
    location: item.location,
    purchase_status: item.purchaseStatus,
    category_id: item.categoryId,
    supplier_id: item.supplierId,
    manage_mode: item.manageMode,
    order_qty: item.orderQty,
    unit_price: item.unitPrice,
    lead_days: item.leadDays,
    next_order_date: item.nextOrderDate,
    last_checked_at: item.lastCheckedAt,
    memo: item.memo,
    updated_at: item.updatedAt,
  }
}

async function loadInventoryNow(): Promise<InventorySnapshot> {
  if (!supabase) {
    const local = readLocal()
    const now = nowIso()
    for (const item of [...local.items]) {
      applyLocalAutoRules(local, item.id, now)
    }
    writeLocal(local)
    return { ...sortSnapshot(local), missing: false, localOnly: true, error: false, authExpired: false }
  }
  const session = await shopSessionState()
  if (session === 'unknown') return { ...emptyInventory(), error: true, localOnly: false }
  if (session !== 'ok') return { ...emptyInventory(), authExpired: true, localOnly: false }
  await refreshInventoryAlertsRemote()
  const [groups, items, links, rules, requests, suppliers, categories, orders, logs] = await Promise.all([
    supabase.from('inventory_groups').select('*'),
    supabase.from('inventory_items').select('*'),
    supabase.from('inventory_item_groups').select('item_id, group_id'),
    supabase.from('inventory_check_rules').select('*'),
    supabase.from('inventory_check_requests').select('*').order('created_at', { ascending: false }),
    supabase.from('inventory_suppliers').select('*'),
    supabase.from('inventory_categories').select('*'),
    supabase.from('inventory_orders').select('*').order('ordered_at', { ascending: false }),
    supabase.from('inventory_logs').select('*').order('created_at', { ascending: false }).limit(20),
  ])
  const firstError = groups.error || items.error || links.error || rules.error || requests.error
    || suppliers.error || categories.error || orders.error || logs.error
  if (isMissing(firstError)) return { ...emptyInventory(), missing: true, localOnly: false }
  if (firstError) return { ...emptyInventory(), error: true }
  const membership = new Map<string, string[]>()
  for (const link of (links.data ?? []) as { item_id?: string; group_id?: string }[]) {
    if (!link.item_id || !link.group_id) continue
    const list = membership.get(link.item_id) ?? []
    list.push(link.group_id)
    membership.set(link.item_id, list)
  }
  return sortSnapshot({
    groups: ((groups.data ?? []) as Record<string, unknown>[]).flatMap(row => { const mapped = mapDbGroup(row); return mapped ? [mapped] : [] }),
    items: ((items.data ?? []) as Record<string, unknown>[]).flatMap(row => {
      if (typeof row.id !== 'string') return []
      const mapped = mapDbItem(row, membership.get(row.id) ?? [])
      return mapped ? [mapped] : []
    }),
    suppliers: ((suppliers.data ?? []) as Record<string, unknown>[]).flatMap(row => { const mapped = mapDbSupplier(row); return mapped ? [mapped] : [] }),
    categories: ((categories.data ?? []) as Record<string, unknown>[]).flatMap(row => { const mapped = mapDbCategory(row); return mapped ? [mapped] : [] }),
    orders: ((orders.data ?? []) as Record<string, unknown>[]).flatMap(row => { const mapped = mapDbOrder(row); return mapped ? [mapped] : [] }),
    logs: ((logs.data ?? []) as Record<string, unknown>[]).flatMap(row => { const mapped = mapDbLog(row); return mapped ? [mapped] : [] }),
    rules: ((rules.data ?? []) as Record<string, unknown>[]).flatMap(row => { const mapped = mapRule(row); return mapped ? [mapped] : [] }),
    requests: ((requests.data ?? []) as Record<string, unknown>[]).flatMap(row => { const mapped = mapRequest(row); return mapped ? [mapped] : [] }),
    missing: false,
    localOnly: false,
    error: false,
    authExpired: false,
  })
}

async function shopSessionState(): Promise<'ok' | 'expired' | 'missing' | 'unknown'> {
  if (!supabase) return 'ok'
  const { data, error } = await supabase.rpc('shop_session_ok')
  if (isMissing(error)) return 'missing'
  if (error) return 'unknown'
  if (data !== true) return 'expired'
  return 'ok'
}

let inventoryFlight: Promise<InventorySnapshot> | null = null

export function loadInventory(): Promise<InventorySnapshot> {
  if (inventoryFlight) return inventoryFlight
  inventoryFlight = loadInventoryNow().finally(() => {
    inventoryFlight = null
  })
  return inventoryFlight
}

export interface StockAlert {
  urgent: number
  reserved: number
  pending: number
  missing: boolean
  authExpired: boolean
  error: boolean
}

let alertFlight: Promise<StockAlert> | null = null

export function loadStockAlert(): Promise<StockAlert> {
  if (alertFlight) return alertFlight
  alertFlight = loadStockAlertNow().finally(() => {
    alertFlight = null
  })
  return alertFlight
}

async function loadStockAlertNow(): Promise<StockAlert> {
  const empty = { urgent: 0, reserved: 0, pending: 0, missing: false, authExpired: false, error: false }
  if (!supabase) return empty
  const session = await shopSessionState()
  if (session === 'unknown') return { ...empty, error: true }
  if (session === 'expired') return { ...empty, authExpired: true }
  if (session === 'missing') return { ...empty, authExpired: true }
  await refreshInventoryAlertsRemote()
  const [items, requests] = await Promise.all([
    supabase.from('inventory_items').select('id, purchase_status').in('purchase_status', ['order_now', 'order_reserved']),
    supabase.from('inventory_check_requests').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
  ])
  const error = items.error || requests.error
  if (isMissing(error)) return { ...empty, missing: true }
  if (error) return { ...empty, error: true }
  const seen = new Set<string>()
  let urgent = 0
  let reserved = 0
  for (const row of (items.data ?? []) as { id?: string; purchase_status?: string }[]) {
    if (!row.id || seen.has(row.id)) continue
    seen.add(row.id)
    if (row.purchase_status === 'order_now') urgent += 1
    else if (row.purchase_status === 'order_reserved') reserved += 1
  }
  return { ...empty, urgent, reserved, pending: requests.count ?? 0 }
}

function sortSnapshot<T extends LocalStore>(store: T): T {
  const byOrder = (a: { sortOrder: number; name: string }, b: { sortOrder: number; name: string }) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ko')
  return {
    ...store,
    groups: [...store.groups].sort(byOrder),
    suppliers: [...store.suppliers].sort(byOrder),
    categories: [...store.categories].sort(byOrder),
    items: [...store.items].sort((a, b) => a.name.localeCompare(b.name, 'ko')),
  }
}

function groupRow(group: StockGroup): Record<string, unknown> {
  return {
    id: group.id,
    name: group.name,
    icon: group.icon,
    color: group.color,
    sort_order: group.sortOrder,
    active: group.active,
    created_at: group.createdAt,
    updated_at: group.updatedAt,
  }
}

export async function saveGroup(group: StockGroup): Promise<SyncResult> {
  if (!supabase) {
    const local = readLocal()
    const index = local.groups.findIndex(row => row.id === group.id)
    if (index >= 0) local.groups[index] = group
    else local.groups.push(group)
    writeLocal(local)
    return 'ok'
  }
  const { error } = await supabase.from('inventory_groups').upsert(groupRow(group))
  if (isMissing(error)) return 'missing'
  return error ? 'error' : 'ok'
}

export async function deleteGroup(id: string): Promise<SyncResult> {
  const now = nowIso()
  if (!supabase) {
    const local = readLocal()
    local.groups = local.groups.filter(row => row.id !== id)
    local.items = local.items.map(item => ({ ...item, groupIds: item.groupIds.filter(groupId => groupId !== id) }))
    local.rules = local.rules.map(rule => (rule.groupId === id ? { ...rule, isActive: false, updatedAt: now } : rule))
    writeLocal(local)
    return 'ok'
  }
  const rules = await supabase.from('inventory_check_rules').update({ is_active: false, updated_at: now }).eq('group_id', id)
  if (isMissing(rules.error)) return 'missing'
  if (rules.error) return 'error'
  const { error } = await supabase.from('inventory_groups').delete().eq('id', id)
  if (isMissing(error)) return 'missing'
  return error ? 'error' : 'ok'
}

export async function saveSupplier(supplier: Supplier): Promise<SyncResult> {
  if (!supabase) {
    const local = readLocal()
    const index = local.suppliers.findIndex(row => row.id === supplier.id)
    if (index >= 0) local.suppliers[index] = supplier
    else local.suppliers.push(supplier)
    writeLocal(local)
    return 'ok'
  }
  const { error } = await supabase.from('inventory_suppliers').upsert({
    id: supplier.id,
    name: supplier.name,
    phone: supplier.phone,
    contact: supplier.contact,
    url: supplier.url,
    lead_days: supplier.leadDays,
    memo: supplier.memo,
    sort_order: supplier.sortOrder,
    active: supplier.active,
    created_at: supplier.createdAt,
    updated_at: supplier.updatedAt,
  })
  if (isMissing(error)) return 'missing'
  return error ? 'error' : 'ok'
}

export async function saveCategory(category: Category): Promise<SyncResult> {
  if (!supabase) {
    const local = readLocal()
    const index = local.categories.findIndex(row => row.id === category.id)
    if (index >= 0) local.categories[index] = category
    else local.categories.push(category)
    writeLocal(local)
    return 'ok'
  }
  const { error } = await supabase.from('inventory_categories').upsert({
    id: category.id,
    name: category.name,
    sort_order: category.sortOrder,
    active: category.active,
    created_at: category.createdAt,
    updated_at: category.updatedAt,
  })
  if (isMissing(error)) return 'missing'
  return error ? 'error' : 'ok'
}

export async function saveItem(item: StockItem): Promise<SyncResult> {
  if (!supabase) {
    const local = readLocal()
    const index = local.items.findIndex(row => row.id === item.id)
    if (index >= 0) local.items[index] = item
    else local.items.push(item)
    writeLocal(local)
    return 'ok'
  }
  const { error } = await supabase.from('inventory_items').upsert(itemRow(item))
  if (isMissing(error)) return 'missing'
  if (error) return 'error'
  const removed = await supabase.from('inventory_item_groups').delete().eq('item_id', item.id)
  if (removed.error) return isMissing(removed.error) ? 'missing' : 'error'
  if (item.groupIds.length === 0) return 'ok'
  const inserted = await supabase.from('inventory_item_groups').insert(item.groupIds.map(groupId => ({ item_id: item.id, group_id: groupId })))
  if (isMissing(inserted.error)) return 'missing'
  return inserted.error ? 'error' : 'ok'
}

export async function deleteItem(id: string): Promise<SyncResult> {
  if (!supabase) {
    const local = readLocal()
    local.items = local.items.filter(item => item.id !== id)
    writeLocal(local)
    return 'ok'
  }
  const { error } = await supabase.from('inventory_items').delete().eq('id', id)
  if (isMissing(error)) return 'missing'
  return error ? 'error' : 'ok'
}

async function changeItems(ids: string[], map: (item: StockItem) => StockItem): Promise<ActionResult> {
  const snap = await loadInventory()
  if (snap.missing) return { result: 'missing', message: '재고 표가 아직 없습니다. Supabase에서 supabase-inventory-checks.sql 을 한 번 실행해 주세요.' }
  if (snap.error) return { result: 'error', message: '재고를 불러오지 못했습니다.' }
  const wanted = new Set(ids)
  const failed: string[] = []
  for (const item of snap.items) {
    if (!wanted.has(item.id)) continue
    const result = await saveItem(map(item))
    if (result !== 'ok') failed.push(item.name)
  }
  if (failed.length > 0) {
    return { result: 'error', message: `저장하지 못한 자재: ${failed.join(', ')}. 같은 선택을 다시 누르면 실패 항목을 다시 시도합니다.`, failedIds: failed }
  }
  return { result: 'ok', message: '' }
}

async function callRpc(name: string, args: Record<string, unknown>): Promise<ActionResult | null> {
  if (!supabase) return null
  const { data, error } = await supabase.rpc(name, args)
  if (isMissing(error)) return null
  return rpcResult(data, error)
}

function asAction(result: SyncResult, ok = ''): ActionResult {
  if (result === 'ok') return { result, message: ok }
  if (result === 'missing') return { result, message: '재고 표가 아직 없습니다. Supabase에서 supabase-inventory-checks.sql 을 한 번 실행해 주세요.' }
  return { result, message: '저장하지 못했습니다. 다시 눌러 주세요.' }
}

export async function saveItemBundle(item: StockItem, previous: StockItem | null): Promise<ActionResult> {
  const storedQty = previous ? previous.qty : null
  const qtyChanged = item.manageMode === 'quantity' && item.qty !== storedQty
  const kind = !qtyChanged ? 'keep' : item.qty == null ? 'clear' : 'correct'
  const key = `edit|${item.id}|${storedQty ?? ''}|${item.qty ?? ''}|${previous?.updatedAt ?? 'new'}`
  const now = nowIso()
  const reservedDate = resolveReservedOrderDate({
    nextStatus: item.purchaseStatus,
    prevStatus: previous?.purchaseStatus ?? 'enough',
    explicitDate: item.nextOrderDate,
    prevDate: previous?.nextOrderDate ?? null,
    now,
  })
  const toSave: StockItem = {
    ...item,
    nextOrderDate: item.purchaseStatus === 'order_reserved' ? reservedDate : item.nextOrderDate,
  }
  const remote = await callRpc('save_inventory_item', {
    p_item: itemRow({ ...toSave, qty: kind === 'keep' ? toSave.qty : storedQty }),
    p_groups: toSave.groupIds,
    p_qty_kind: kind,
    p_qty: toSave.qty,
    p_request_key: key,
  })
  if (remote) return remote
  const saved = await saveItem({ ...toSave, qty: previous ? previous.qty : null })
  if (saved !== 'ok') return asAction(saved)
  if (qtyChanged) {
    const applied = await applyInventoryQty(
      toSave.id,
      toSave.qty == null ? { kind: 'clear' } : { kind: 'correct', qty: toSave.qty },
      key,
    )
    if (applied.result === 'ok' || applied.result === 'duplicate') return { result: 'ok', message: applied.message }
    return { ...applied, message: `자재 설명은 저장되었습니다. 수량은 반영되지 않았습니다. ${applied.message}` }
  }
  if (!supabase) {
    const local = readLocal()
    const notice = applyLocalAutoRules(local, toSave.id, now)
    writeLocal(local)
    return { result: 'ok', message: notice }
  }
  return { result: 'ok', message: '' }
}

export async function assignGroups(itemIds: string[], groupId: string, mode: 'add' | 'move'): Promise<ActionResult> {
  const remote = await callRpc('assign_inventory_items', {
    p_item_ids: itemIds,
    p_mode: mode === 'move' ? 'move_group' : 'add_group',
    p_target: groupId,
    p_request_key: `assign|${mode}|${groupId}|${[...itemIds].sort().join(',')}`,
  })
  if (remote) return remote
  const now = nowIso()
  return changeItems(itemIds, item => ({
    ...item,
    groupIds: mode === 'move' ? [groupId] : Array.from(new Set([...item.groupIds, groupId])),
    updatedAt: now,
  }))
}

export async function mergeGroups(fromId: string, intoId: string): Promise<ActionResult> {
  const remote = await callRpc('merge_inventory_groups', {
    p_from: fromId,
    p_into: intoId,
    p_request_key: `merge-group|${fromId}|${intoId}`,
  })
  if (remote) return remote
  const snap = await loadInventory()
  if (snap.missing) return asAction('missing')
  if (snap.error) return asAction('error')
  const ids = snap.items.filter(item => item.groupIds.includes(fromId)).map(item => item.id)
  const moved = await assignGroups(ids, intoId, 'add')
  if (moved.result !== 'ok' && moved.result !== 'duplicate') return moved
  const stripped = await changeItems(ids, item => ({
    ...item,
    groupIds: item.groupIds.filter(id => id !== fromId),
    updatedAt: nowIso(),
  }))
  if (stripped.result !== 'ok') return stripped
  return asAction(await deleteGroup(fromId), '그룹을 합쳤습니다.')
}

export async function moveItemsToSupplier(itemIds: string[], supplierId: string | null): Promise<ActionResult> {
  const remote = await callRpc('assign_inventory_items', {
    p_item_ids: itemIds,
    p_mode: 'supplier',
    p_target: supplierId,
    p_request_key: `supplier|${supplierId ?? ''}|${[...itemIds].sort().join(',')}`,
  })
  if (remote) return remote
  const now = nowIso()
  return changeItems(itemIds, item => ({ ...item, supplierId, updatedAt: now }))
}

export async function mergeSuppliers(fromId: string, intoId: string): Promise<ActionResult> {
  const remote = await callRpc('merge_inventory_suppliers', {
    p_from: fromId,
    p_into: intoId,
    p_request_key: `merge-supplier|${fromId}|${intoId}`,
  })
  if (remote) return remote
  const snap = await loadInventory()
  if (snap.missing) return asAction('missing')
  if (snap.error) return asAction('error')
  const moved = await moveItemsToSupplier(snap.items.filter(item => item.supplierId === fromId).map(item => item.id), intoId)
  if (moved.result !== 'ok' && moved.result !== 'duplicate') return moved
  const source = snap.suppliers.find(row => row.id === fromId)
  if (!source) return { result: 'ok', message: '구매처를 합쳤습니다.' }
  return asAction(await saveSupplier({ ...source, active: false, updatedAt: nowIso() }), '구매처를 합쳤습니다. 지난 발주 기록의 이름은 바꾸지 않습니다.')
}

export async function mergeCategories(fromId: string, intoId: string): Promise<ActionResult> {
  const remote = await callRpc('merge_inventory_categories', {
    p_from: fromId,
    p_into: intoId,
    p_request_key: `merge-category|${fromId}|${intoId}`,
  })
  if (remote) return remote
  const snap = await loadInventory()
  if (snap.missing) return asAction('missing')
  if (snap.error) return asAction('error')
  const now = nowIso()
  const moved = await changeItems(
    snap.items.filter(item => item.categoryId === fromId).map(item => item.id),
    item => ({ ...item, categoryId: intoId, updatedAt: now }),
  )
  if (moved.result !== 'ok') return moved
  const source = snap.categories.find(row => row.id === fromId)
  if (!source) return { result: 'ok', message: '카테고리를 합쳤습니다.' }
  return asAction(await saveCategory({ ...source, active: false, updatedAt: now }), '카테고리를 합쳤습니다.')
}

function rpcResult(data: unknown, error: { code?: string; message?: string } | null): ActionResult {
  if (isMissing(error)) return { result: 'missing', message: '재고 표가 아직 없습니다. Supabase에서 supabase-inventory-checks.sql 을 한 번 실행해 주세요.' }
  if (error) return { result: 'error', message: error.message || '재고를 저장하지 못했습니다.' }
  if (data && typeof data === 'object' && (data as { duplicate?: boolean }).duplicate) {
    return { result: 'duplicate', message: '이미 반영된 요청입니다.' }
  }
  const notice = data && typeof data === 'object' && typeof (data as { notice?: unknown }).notice === 'string'
    ? (data as { notice: string }).notice
    : ''
  return { result: 'ok', message: notice }
}

async function refreshInventoryAlertsRemote(): Promise<void> {
  if (!supabase) return
  const { error } = await supabase.rpc('refresh_inventory_alerts')
  if (error && !isMissing(error)) {
    // 조회는 계속. v5.3 미적용 환경에서도 기존 목록을 보여 준다.
  }
}

function applyLocalAutoRules(local: LocalStore, itemId: string, now: string): string {
  const item = local.items.find(row => row.id === itemId)
  if (!item) return ''
  const hasOpenOrder = local.orders.some(order => order.itemId === itemId && (order.status === 'ordered' || order.status === 'partial'))
  const applied = applyInventoryAutoRules({
    id: item.id,
    manageMode: item.manageMode,
    qty: item.qty,
    minQty: item.minQty,
    purchaseStatus: item.purchaseStatus,
    nextOrderDate: item.nextOrderDate,
    lastCheckedAt: item.lastCheckedAt,
    updatedAt: item.updatedAt,
  }, now, { hasOpenOrder })
  if (applied.logs.length === 0) return applied.notice
  local.items = local.items.map(row => (row.id === itemId
    ? {
        ...row,
        purchaseStatus: applied.item.purchaseStatus,
        nextOrderDate: applied.item.nextOrderDate,
        updatedAt: applied.item.updatedAt,
      }
    : row))
  for (const log of applied.logs) local.logs.unshift(log)
  return applied.notice
}

function withPlanItem(item: StockItem, next: { qty: number | null; purchaseStatus: PurchaseStatus; lastCheckedAt: string | null; updatedAt: string }): StockItem {
  return { ...item, qty: next.qty, purchaseStatus: next.purchaseStatus, lastCheckedAt: next.lastCheckedAt, updatedAt: next.updatedAt }
}

export async function applyInventoryQty(itemId: string, action: QtyAction, requestKey: string): Promise<ActionResult> {
  if (!supabase) {
    const local = readLocal()
    const item = local.items.find(row => row.id === itemId)
    if (!item) return { result: 'error', message: '자재를 찾지 못했습니다.' }
    const now = nowIso()
    const planned = planQty(item, action, now, requestKey, local.logs)
    if ('duplicate' in planned) return { result: 'duplicate', message: '이미 반영된 요청입니다.' }
    if ('error' in planned) return { result: 'error', message: planned.error }
    local.items = local.items.map(row => (row.id === itemId ? withPlanItem(row, planned.item) : row))
    local.logs.unshift(planned.log)
    const notice = applyLocalAutoRules(local, itemId, now)
    writeLocal(local)
    return { result: 'ok', message: notice }
  }
  const qty = action.kind === 'delta' ? action.delta : action.kind === 'clear' ? null : action.qty
  const { data, error } = await supabase.rpc('apply_inventory_qty', {
    p_item_id: itemId,
    p_kind: action.kind,
    p_qty: qty,
    p_request_key: requestKey,
  })
  return rpcResult(data, error)
}

export async function applyInventoryStatus(itemId: string, status: PurchaseStatus, requestKey: string): Promise<ActionResult> {
  if (!supabase) {
    const local = readLocal()
    const item = local.items.find(row => row.id === itemId)
    if (!item) return { result: 'error', message: '자재를 찾지 못했습니다.' }
    const now = nowIso()
    const planned = planStatus(item, status, now, requestKey, local.logs)
    if ('duplicate' in planned) return { result: 'duplicate', message: '이미 반영된 요청입니다.' }
    if ('error' in planned) return { result: 'error', message: planned.error }
    const nextOrderDate = resolveReservedOrderDate({
      nextStatus: status,
      prevStatus: item.purchaseStatus,
      prevDate: item.nextOrderDate,
      now,
    })
    local.items = local.items.map(row => (row.id === itemId
      ? { ...withPlanItem(row, planned.item), nextOrderDate: status === 'order_reserved' ? nextOrderDate : row.nextOrderDate }
      : row))
    local.logs.unshift({
      ...planned.log,
      note: status === 'order_reserved' ? `${status} date=${nextOrderDate ?? ''}` : planned.log.note,
    })
    let notice = applyLocalAutoRules(local, itemId, now)
    const after = local.items.find(row => row.id === itemId)
    if (!notice && status === 'enough' && after && isBelowMinimum(after)) {
      notice = '최소 재고 이하입니다. 충분으로 두어도 부족 상태로 안내됩니다.'
    } else if (!notice && status === 'order_reserved' && after?.nextOrderDate) {
      notice = `다음 주문일: ${after.nextOrderDate}`
    }
    writeLocal(local)
    return { result: 'ok', message: notice }
  }
  const { data, error } = await supabase.rpc('set_inventory_status', {
    p_item_id: itemId,
    p_status: status,
    p_request_key: requestKey,
  })
  return rpcResult(data, error)
}

export async function placeInventoryOrder(input: {
  itemId: string
  supplierId: string | null
  supplierName: string
  qty: number
  unitPrice: number | null
  expectedAt: string | null
  note: string
  orderId: string
  requestKey: string
}): Promise<ActionResult> {
  if (!supabase) {
    const local = readLocal()
    const item = local.items.find(row => row.id === input.itemId)
    if (!item) return { result: 'error', message: '자재를 찾지 못했습니다.' }
    const planned = planPlaceOrder({
      item,
      orders: local.orders,
      supplierId: input.supplierId,
      supplierName: input.supplierName,
      qty: input.qty,
      unitPrice: input.unitPrice,
      expectedAt: input.expectedAt,
      note: input.note,
      now: nowIso(),
      orderId: input.orderId,
      requestKey: input.requestKey,
      logs: local.logs,
    })
    if ('duplicate' in planned) return { result: 'duplicate', message: '이미 반영된 요청입니다.' }
    if ('error' in planned) return { result: 'error', message: planned.error }
    local.items = local.items.map(row => (row.id === input.itemId ? withPlanItem(row, planned.item) : row))
    local.orders.unshift(planned.order)
    local.logs.unshift(planned.log)
    writeLocal(local)
    return { result: 'ok', message: '' }
  }
  const { data, error } = await supabase.rpc('place_inventory_order', {
    p_order_id: input.orderId,
    p_item_id: input.itemId,
    p_supplier_id: input.supplierId,
    p_supplier_name: input.supplierName,
    p_qty: input.qty,
    p_unit_price: input.unitPrice,
    p_expected_at: input.expectedAt,
    p_note: input.note,
    p_request_key: input.requestKey,
  })
  return rpcResult(data, error)
}

export async function setInventoryExpectedAt(orderId: string, expectedAt: string | null): Promise<ActionResult> {
  if (!supabase) {
    const local = readLocal()
    const order = local.orders.find(row => row.id === orderId)
    if (!order || (order.status !== 'ordered' && order.status !== 'partial')) {
      return { result: 'error', message: '진행 중인 발주를 찾지 못했습니다.' }
    }
    local.orders = local.orders.map(row => (row.id === orderId ? { ...row, expectedAt } : row))
    writeLocal(local)
    return { result: 'ok', message: '' }
  }
  const { data, error } = await supabase.rpc('set_inventory_expected_at', {
    p_order_id: orderId,
    p_expected_at: expectedAt,
  })
  if (error && `${error.code ?? ''} ${error.message ?? ''}`.includes('set_inventory_expected_at')) {
    return { result: 'error', message: '도착일 저장 함수가 아직 없습니다. supabase-tshirt-stock.sql 을 한 번 실행해 주세요.' }
  }
  return rpcResult(data, error)
}

export async function receiveInventoryOrder(orderId: string, qty: number, requestKey: string): Promise<ActionResult> {
  if (!supabase) {
    const local = readLocal()
    const order = local.orders.find(row => row.id === orderId)
    const item = order ? local.items.find(row => row.id === order.itemId) : undefined
    if (!order || !item) return { result: 'error', message: '발주를 찾지 못했습니다.' }
    const now = nowIso()
    const planned = planReceive({ item, order, qty, now, requestKey, logs: local.logs })
    if ('duplicate' in planned) return { result: 'duplicate', message: '이미 반영된 요청입니다.' }
    if ('error' in planned) return { result: 'error', message: planned.error }
    local.items = local.items.map(row => (row.id === item.id ? withPlanItem(row, planned.item) : row))
    local.orders = local.orders.map(row => (row.id === orderId ? planned.order : row))
    local.logs.unshift(planned.log)
    const notice = applyLocalAutoRules(local, item.id, now)
    writeLocal(local)
    return { result: 'ok', message: notice }
  }
  const { data, error } = await supabase.rpc('receive_inventory_order', {
    p_order_id: orderId,
    p_qty: qty,
    p_request_key: requestKey,
  })
  return rpcResult(data, error)
}

export async function cancelInventoryOrder(orderId: string, requestKey: string): Promise<ActionResult> {
  if (!supabase) {
    const local = readLocal()
    const order = local.orders.find(row => row.id === orderId)
    const item = order ? local.items.find(row => row.id === order.itemId) : undefined
    if (!order || !item) return { result: 'error', message: '발주를 찾지 못했습니다.' }
    const now = nowIso()
    const planned = planCancelOrder({ item, order, now, requestKey, logs: local.logs })
    if ('duplicate' in planned) return { result: 'duplicate', message: '이미 반영된 요청입니다.' }
    if ('error' in planned) return { result: 'error', message: planned.error }
    local.items = local.items.map(row => (row.id === item.id ? withPlanItem(row, planned.item) : row))
    local.orders = local.orders.map(row => (row.id === orderId ? planned.order : row))
    local.logs.unshift(planned.log)
    const notice = applyLocalAutoRules(local, item.id, now)
    writeLocal(local)
    return { result: 'ok', message: notice }
  }
  const { data, error } = await supabase.rpc('cancel_inventory_order', {
    p_order_id: orderId,
    p_request_key: requestKey,
  })
  return rpcResult(data, error)
}

export async function saveRule(rule: CheckRule): Promise<SyncResult> {
  if (!supabase) {
    const local = readLocal()
    const index = local.rules.findIndex(row => row.id === rule.id)
    if (index >= 0) local.rules[index] = rule
    else local.rules.push(rule)
    writeLocal(local)
    return 'ok'
  }
  const { error } = await supabase.from('inventory_check_rules').upsert(ruleRow(rule))
  if (isMissing(error)) return 'missing'
  return error ? 'error' : 'ok'
}

export async function deleteRule(id: string): Promise<SyncResult> {
  if (!supabase) {
    const local = readLocal()
    local.rules = local.rules.filter(rule => rule.id !== id)
    writeLocal(local)
    return 'ok'
  }
  const { error } = await supabase.from('inventory_check_rules').delete().eq('id', id)
  if (isMissing(error)) return 'missing'
  return error ? 'error' : 'ok'
}

async function writeRequests(rows: CheckRequest[]): Promise<SyncResult> {
  if (rows.length === 0) return 'ok'
  if (!supabase) {
    const local = readLocal()
    for (const row of rows) {
      const index = local.requests.findIndex(item => item.id === row.id)
      if (index >= 0) local.requests[index] = row
      else local.requests.unshift(row)
    }
    writeLocal(local)
    return 'ok'
  }
  const { error } = await supabase.from('inventory_check_requests').upsert(rows.map(requestRow))
  if (isMissing(error)) return 'missing'
  return error ? 'error' : 'ok'
}

export async function saveRequest(row: CheckRequest): Promise<SyncResult> {
  return writeRequests([row])
}

export async function applyOrderEvent(order: OrderListItem, event: CheckTrigger): Promise<SyncResult> {
  if (!supabase) {
    const local = readLocal()
    const changes = reconcileOrderChecks({ order, rules: local.rules, existing: local.requests, event, now: nowIso() })
    return writeRequests(changes)
  }
  const [rulesResult, existingResult] = await Promise.all([
    supabase.from('inventory_check_rules').select('*'),
    supabase.from('inventory_check_requests').select('*').eq('source_order_id', order.id),
  ])
  const error = rulesResult.error || existingResult.error
  if (isMissing(error)) return 'missing'
  if (error) return 'error'
  const rules = ((rulesResult.data ?? []) as Record<string, unknown>[]).flatMap(row => {
    const mapped = mapRule(row)
    return mapped ? [mapped] : []
  })
  const existing = ((existingResult.data ?? []) as Record<string, unknown>[]).flatMap(row => {
    const mapped = mapRequest(row)
    return mapped ? [mapped] : []
  })
  const changes = reconcileOrderChecks({ order, rules, existing, event, now: nowIso() })
  return writeRequests(changes)
}

export async function cancelPendingChecks(orderId: string): Promise<SyncResult> {
  const now = nowIso()
  if (!supabase) {
    const local = readLocal()
    const changes = local.requests
      .filter(row => row.sourceOrderId === orderId && row.status === 'pending')
      .map(row => ({ ...row, status: 'cancelled' as const, updatedAt: now }))
    return writeRequests(changes)
  }
  const { error } = await supabase
    .from('inventory_check_requests')
    .update({ status: 'cancelled', updated_at: now })
    .eq('source_order_id', orderId)
    .eq('status', 'pending')
  if (isMissing(error)) return 'missing'
  return error ? 'error' : 'ok'
}

export interface HistoryQuery {
  itemId?: string
  kind?: string
  status?: string
  from?: string
  to?: string
  before?: string
  limit?: number
}

function historyEnd(to: string | undefined): string | undefined {
  if (!to) return undefined
  return /^\d{4}-\d{2}-\d{2}$/.test(to) ? `${to}T23:59:59.999Z` : to
}

function pageRows<T>(
  rows: T[],
  dateOf: (row: T) => string,
  query: HistoryQuery,
  limit: number,
  match: (row: T) => boolean,
): { rows: T[]; hasMore: boolean } {
  const end = historyEnd(query.to)
  const filtered = rows.filter(row => {
    if (!match(row)) return false
    const date = dateOf(row)
    if (query.from && date < query.from) return false
    if (end && date > end) return false
    if (query.before && date >= query.before) return false
    return true
  }).sort((left, right) => dateOf(right).localeCompare(dateOf(left)))
  return { rows: filtered.slice(0, limit), hasMore: filtered.length > limit }
}

export async function loadStockLogs(query: HistoryQuery): Promise<{ rows: StockLog[]; hasMore: boolean; message: string }> {
  const limit = query.limit ?? 30
  if (!supabase) {
    const page = pageRows(readLocal().logs, row => row.createdAt, query, limit, row => (
      (!query.itemId || row.itemId === query.itemId) && (!query.kind || row.kind === query.kind)
    ))
    return { ...page, message: '' }
  }
  let request = supabase.from('inventory_logs').select('*').order('created_at', { ascending: false }).limit(limit + 1)
  if (query.itemId) request = request.eq('item_id', query.itemId)
  if (query.kind) request = request.eq('kind', query.kind)
  if (query.from) request = request.gte('created_at', query.from)
  const end = historyEnd(query.to)
  if (end) request = request.lte('created_at', end)
  if (query.before) request = request.lt('created_at', query.before)
  const { data, error } = await request
  if (isMissing(error)) return { rows: [], hasMore: false, message: '재고 표가 아직 없습니다.' }
  if (error) return { rows: [], hasMore: false, message: '이력을 불러오지 못했습니다.' }
  const mapped = ((data ?? []) as Record<string, unknown>[]).flatMap(row => {
    const log = mapDbLog(row)
    return log ? [log] : []
  })
  return { rows: mapped.slice(0, limit), hasMore: mapped.length > limit, message: '' }
}

export async function loadMaterialOrders(query: HistoryQuery): Promise<{ rows: MaterialOrder[]; hasMore: boolean; message: string }> {
  const limit = query.limit ?? 30
  if (!supabase) {
    const page = pageRows(readLocal().orders, row => row.orderedAt, query, limit, row => (
      (!query.itemId || row.itemId === query.itemId) && (!query.status || row.status === query.status)
    ))
    return { ...page, message: '' }
  }
  let request = supabase.from('inventory_orders').select('*').order('ordered_at', { ascending: false }).limit(limit + 1)
  if (query.itemId) request = request.eq('item_id', query.itemId)
  if (query.status) request = request.eq('status', query.status)
  if (query.from) request = request.gte('ordered_at', query.from)
  const end = historyEnd(query.to)
  if (end) request = request.lte('ordered_at', end)
  if (query.before) request = request.lt('ordered_at', query.before)
  const { data, error } = await request
  if (isMissing(error)) return { rows: [], hasMore: false, message: '재고 표가 아직 없습니다.' }
  if (error) return { rows: [], hasMore: false, message: '발주 이력을 불러오지 못했습니다.' }
  const mapped = ((data ?? []) as Record<string, unknown>[]).flatMap(row => {
    const order = mapDbOrder(row)
    return order ? [order] : []
  })
  return { rows: mapped.slice(0, limit), hasMore: mapped.length > limit, message: '' }
}

let channel: ReturnType<NonNullable<typeof supabase>['channel']> | null = null
const listeners = new Set<() => void>()
let emitTimer = 0

function emitChange() {
  window.clearTimeout(emitTimer)
  emitTimer = window.setTimeout(() => {
    listeners.forEach(listener => listener())
  }, 250)
}

export function subscribeInventory(listener: () => void): () => void {
  listeners.add(listener)
  if (supabase && !channel) {
    channel = supabase
      .channel('inventory-checks')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory_items' }, emitChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory_item_groups' }, emitChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory_groups' }, emitChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory_suppliers' }, emitChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory_categories' }, emitChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory_orders' }, emitChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory_logs' }, emitChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory_check_rules' }, emitChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory_check_requests' }, emitChange)
      .subscribe()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && channel && supabase) {
      void supabase.removeChannel(channel)
      channel = null
    }
  }
}
