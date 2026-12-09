import assert from 'node:assert/strict'
import {
  checkPhrase,
  explainRule,
  markChecked,
  orderLines,
  pendingCount,
  reconcileOrderChecks,
  ruleMatches,
  stockTabAlert,
  type CheckRequest,
  type CheckRule,
  type OrderLine,
} from '../src/lib/inventoryChecks.ts'
import {
  applyInventoryAutoRules,
  averageCycleDays,
  averageDeliveryDays,
  isBelowMinimum,
  parseStockImport,
  planCancelOrder,
  planPlaceOrder,
  planQty,
  planReceive,
  planStatus,
  previewImport,
  resolveReservedOrderDate,
  seoulDateKey,
  seoulNextMonthFirst,
  supplierRollup,
  visibleMaterials,
  type MaterialOrder,
  type QtyItem,
} from '../src/lib/inventoryOps.ts'
import type { OrderListItem } from '../src/types.ts'
import { draftHasContent, draftIsFresh, DRAFT_TTL_MS } from '../src/lib/orderDraft.ts'
import { deleteJobId, dropCheckJobs, readCheckQueue, saveJobId, upsertCheckJob, type CheckJob } from '../src/lib/checkQueue.ts'
import { newPinAccepted } from '../src/lib/shopToken.ts'

const now = '2026-12-10T01:00:00.000Z'

function rule(partial: Partial<CheckRule> = {}): CheckRule {
  return {
    id: 'rule-tshirt',
    name: '티셔츠',
    productId: 'tshirt',
    productKeyword: '스티커',
    groupId: 'grp-shirt',
    itemId: 'item-shirt',
    minimumQuantity: 30,
    quantityUnit: null,
    unitMode: 'required',
    triggerEvent: 'save',
    isActive: true,
    createdAt: now,
    updatedAt: now,
    ...partial,
  }
}

function order(quantity: number | null): OrderListItem {
  return {
    id: 'order-1',
    ordererName: '고객',
    orderChannel: '',
    deliveryLabel: '',
    deliveryDate: '',
    deliveryDateOther: '',
    orderProduct: '티셔츠',
    fullText: '',
    orderType: 'tshirt',
    designImages: [],
    memo: '',
    orderBlocks: [
      {
        orderType: 'tshirt',
        tshirtItem: {
          designImages: [],
          shirtType: '면',
          shirtTypeOther: '',
          color: '블랙',
          colorOther: '',
          sizeMemo: quantity == null ? '상담 후' : '',
          sizes: quantity == null ? undefined : { L: quantity },
        },
      },
    ],
  }
}

function line(partial: Partial<OrderLine> = {}): OrderLine {
  return {
    lineKey: 'tshirt:면 블랙:0',
    productId: 'tshirt',
    productName: '티셔츠',
    detail: '면 블랙',
    quantity: 150,
    unit: null,
    ...partial,
  }
}

const lines = orderLines(order(150))
assert.equal(lines.length, 1)
assert.equal(lines[0].quantity, 150)
assert.equal(lines[0].unit, null)
assert.equal(ruleMatches(rule(), lines[0]), true)
assert.equal(ruleMatches(rule(), line({ quantity: 10 })), false)
assert.equal(ruleMatches(rule({ minimumQuantity: null }), line({ quantity: null })), true)
assert.equal(ruleMatches(rule({ quantityUnit: '장' }), lines[0]), false)
assert.equal(ruleMatches(rule({ productId: 'tshirt', productKeyword: '없는말' }), lines[0]), true)
assert.equal(ruleMatches(rule({ productId: null, productKeyword: '면' }), lines[0]), true)
assert.equal(ruleMatches(rule({ productId: null, productKeyword: '솔벤트' }), lines[0]), false)
assert.equal(ruleMatches(rule({ isActive: false }), lines[0]), false)

const first = reconcileOrderChecks({ order: order(150), rules: [rule()], existing: [], event: 'save', now })
assert.equal(first.length, 1)
assert.equal(first[0].status, 'pending')
assert.equal(checkPhrase(first[0]), '티셔츠 150 주문 — 재고 확인 필요')
const again = reconcileOrderChecks({ order: order(150), rules: [rule()], existing: first, event: 'save', now })
assert.equal(again.length, 0)

const checked = markChecked(first[0], now, '재고 있음', null)
const item = { id: 'item-shirt', qty: 12, purchaseStatus: 'enough' as const }
const changed = reconcileOrderChecks({ order: order(40), rules: [rule()], existing: [checked], event: 'save', now })
assert.equal(item.qty, 12)
assert.equal(changed.length, 1)
assert.equal(changed[0].status, 'pending')
assert.equal(changed[0].orderedQuantity, 40)
assert.equal(changed[0].history.length, 1)
assert.equal(changed[0].history[0].memo, '재고 있음')

const removed = reconcileOrderChecks({
  order: { ...order(150), orderBlocks: [] },
  rules: [rule()],
  existing: first,
  event: 'save',
  now,
})
assert.equal(removed[0].status, 'cancelled')

const kept: CheckRequest = { ...checked, status: 'checked' }
const deleted = reconcileOrderChecks({ order: order(150), rules: [rule()], existing: [kept, first[0]], event: 'delete', now })
assert.equal(deleted.length, 1)
assert.equal(deleted[0].id, first[0].id)
assert.equal(deleted[0].status, 'cancelled')

const completeOnly = reconcileOrderChecks({
  order: order(150),
  rules: [rule({ triggerEvent: 'complete' })],
  existing: [],
  event: 'save',
  now,
})
assert.equal(completeOnly.length, 0)
const onComplete = reconcileOrderChecks({
  order: order(150),
  rules: [rule({ triggerEvent: 'complete' })],
  existing: [],
  event: 'complete',
  now,
})
assert.equal(onComplete.length, 1)

const urgent = stockTabAlert([
  { id: 'cloth', purchaseStatus: 'order_now' },
  { id: 'cloth', purchaseStatus: 'order_now' },
  { id: 'film', purchaseStatus: 'order_reserved' },
])
assert.deepEqual(urgent, { tone: 'urgent', count: 1 })
const reserved = stockTabAlert([
  { id: 'film', purchaseStatus: 'order_reserved' },
  { id: 'ink', purchaseStatus: 'ordering' },
  { id: 'paper', purchaseStatus: 'enough' },
])
assert.deepEqual(reserved, { tone: 'reserved', count: 1 })
const calm = stockTabAlert([
  { id: 'ink', purchaseStatus: 'ordering' },
  { id: 'paper', purchaseStatus: 'enough' },
])
assert.deepEqual(calm, { tone: 'default', count: 0 })
assert.equal(pendingCount([first[0], checked], ''), 1)
assert.equal(pendingCount([first[0]], 'other'), 0)
assert.equal(pendingCount([first[0]], 'grp-shirt'), 1)
assert.equal(ruleMatches(rule({ quantityUnit: '장', unitMode: 'numeric' }), lines[0]), true)
assert.equal(ruleMatches(rule({ quantityUnit: '장', unitMode: 'numeric' }), line({ unit: '개' })), false)
assert.match(explainRule(rule({ quantityUnit: '장' })), /맞지 않습니다/)
assert.deepEqual(stockTabAlert([{ id: 'done', purchaseStatus: 'checked' }]), { tone: 'default', count: 0 })

const cloth: QtyItem = {
  id: 'cloth',
  manageMode: 'quantity',
  qty: null,
  purchaseStatus: 'enough',
  lastCheckedAt: null,
  updatedAt: now,
}
const counted = planQty(cloth, { kind: 'stocktake', qty: 8 }, now, 'take-1', [])
assert.ok(!('error' in counted) && !('duplicate' in counted))
if (!('error' in counted) && !('duplicate' in counted)) {
  assert.equal(counted.item.qty, 8)
  assert.equal(counted.log.beforeQty, null)
  const again = planQty(counted.item, { kind: 'stocktake', qty: 8 }, now, 'take-1', [counted.log])
  assert.ok('duplicate' in again)
  const negative = planQty(counted.item, { kind: 'out', qty: 9 }, now, 'out-1', [counted.log])
  assert.equal('error' in negative && negative.error, '출고 수량이 현재 재고보다 많습니다.')
}
const statusOnly = planQty({ ...cloth, manageMode: 'status', qty: 3 }, { kind: 'out', qty: 1 }, now, 'no-qty', [])
assert.equal('error' in statusOnly && statusOnly.error.includes('상태'), true)
const checkedStatus = planStatus({ ...cloth, qty: 4 }, 'checked', now, 'st-1', [])
assert.ok(!('error' in checkedStatus) && !('duplicate' in checkedStatus))
if (!('error' in checkedStatus) && !('duplicate' in checkedStatus)) assert.equal(checkedStatus.item.qty, 4)

const placed = planPlaceOrder({
  item: { ...cloth, name: '면', qty: 4 },
  orders: [],
  supplierId: 'sup-1',
  supplierName: '원단집',
  qty: 10,
  unitPrice: 1500,
  expectedAt: '2026-12-20',
  note: '',
  now,
  orderId: 'ord-1',
  requestKey: 'place-1',
  logs: [],
})
assert.ok(!('error' in placed) && !('duplicate' in placed))
if (!('error' in placed) && !('duplicate' in placed)) {
  assert.equal(placed.item.qty, 4)
  assert.equal(placed.order.supplierName, '원단집')
  assert.equal(placed.order.unitPrice, 1500)
  const blocked = planPlaceOrder({
    item: { ...cloth, name: '면', qty: 4 },
    orders: [placed.order],
    supplierId: 'sup-1',
    supplierName: '다른집',
    qty: 1,
    unitPrice: 9,
    expectedAt: null,
    note: '',
    now,
    orderId: 'ord-2',
    requestKey: 'place-2',
    logs: [],
  })
  assert.equal('error' in blocked && blocked.error, '이미 발주 중인 자재입니다.')
  const partial = planReceive({ item: placed.item, order: placed.order, qty: 4, now, requestKey: 'rcv-1', logs: [placed.log] })
  assert.ok(!('error' in partial) && !('duplicate' in partial))
  if (!('error' in partial) && !('duplicate' in partial)) {
    assert.equal(partial.item.qty, 8)
    assert.equal(partial.order.status, 'partial')
    const replay = planReceive({ item: placed.item, order: placed.order, qty: 4, now, requestKey: 'rcv-1', logs: [placed.log, partial.log] })
    assert.ok('duplicate' in replay)
    const rest = planReceive({ item: partial.item, order: partial.order, qty: 6, now, requestKey: 'rcv-2', logs: [placed.log, partial.log] })
    assert.ok(!('error' in rest) && !('duplicate' in rest))
    if (!('error' in rest) && !('duplicate' in rest)) assert.equal(rest.order.status, 'received')
  }
  const statusReceive = planReceive({
    item: { ...placed.item, manageMode: 'status', qty: 4 },
    order: placed.order,
    qty: 10,
    now,
    requestKey: 'rcv-status',
    logs: [],
  })
  assert.ok(!('error' in statusReceive) && !('duplicate' in statusReceive))
  if (!('error' in statusReceive) && !('duplicate' in statusReceive)) assert.equal(statusReceive.item.qty, 4)
  const cancelled = planCancelOrder({ item: placed.item, order: placed.order, now, requestKey: 'cancel-1', logs: [placed.log] })
  assert.ok(!('error' in cancelled) && !('duplicate' in cancelled))
  if (!('error' in cancelled) && !('duplicate' in cancelled)) {
    assert.equal(cancelled.item.qty, 4)
    assert.equal(cancelled.order.status, 'cancelled')
    assert.equal(cancelled.order.unitPrice, 1500)
    assert.equal(cancelled.order.supplierName, '원단집')
  }
}

const shared = [
  { id: 'ink', supplierId: 'shop', purchaseStatus: 'order_now' as const, unitPrice: 1000, orderQty: 2, name: '잉크', groupIds: ['a', 'b'], categoryId: null },
  { id: 'ink', supplierId: 'shop', purchaseStatus: 'order_now' as const, unitPrice: 1000, orderQty: 2, name: '잉크', groupIds: ['a'], categoryId: null },
  { id: 'film', supplierId: 'shop', purchaseStatus: 'order_reserved' as const, unitPrice: null, orderQty: 5, name: '필름', groupIds: ['a'], categoryId: null },
]
const roll = supplierRollup(shared, 'shop')
assert.equal(roll.orderNow.length, 1)
assert.equal(roll.estimatedAmount, 2000)
assert.equal(roll.skippedPrice, 1)
assert.equal(visibleMaterials(shared, { kind: 'all' }).length, 2)
const blankPrice = parseStockImport([{ name: '고리', supplier: '철물', qty: '' }, { spec: '없음' }])
assert.equal(blankPrice.rows[0].qty, null)
assert.equal(blankPrice.rows[0].supplierName, '철물')
assert.equal(blankPrice.rejected, 1)
const seen = previewImport([{ name: '고리', spec: '' }], blankPrice.rows)
assert.equal(seen.duplicates.length, 1)
const cycle = averageCycleDays([{ orderedAt: '2026-12-01T00:00:00.000Z' }, { orderedAt: '2026-12-11T00:00:00.000Z' }])
assert.equal(cycle, 10)
const delivered: MaterialOrder = {
  id: 'ord',
  itemId: 'cloth',
  itemName: '면',
  supplierId: 'sup-1',
  supplierName: '원단집',
  qtyOrdered: 1,
  qtyReceived: 1,
  unitPrice: 1500,
  status: 'received',
  orderedAt: '2026-12-01T00:00:00.000Z',
  expectedAt: null,
  receivedAt: '2026-12-04T00:00:00.000Z',
  note: '',
  updatedAt: now,
}
assert.equal(averageDeliveryDays([delivered]), 3)

assert.equal(draftIsFresh(new Date().toISOString()), true)
assert.equal(draftIsFresh(new Date(Date.now() - DRAFT_TTL_MS - 1000).toISOString(), Date.now()), false)
assert.equal(draftHasContent({
  ordererName: '  ',
  orderChannel: '',
  memo: '',
  orderBlocks: [],
  popItems: [],
  stickerItems: [],
  dtfItems: [],
  uvItems: [],
  cardBannerItems: [],
  expenseContent: '',
  quoteAmountInput: '',
  editingOrderId: null,
}), false)
assert.equal(draftHasContent({
  ordererName: '고객',
  orderChannel: '',
  memo: '',
  orderBlocks: [],
  popItems: [],
  stickerItems: [],
  dtfItems: [],
  uvItems: [],
  cardBannerItems: [],
  expenseContent: '',
  quoteAmountInput: '',
  editingOrderId: null,
}), true)

let queue: CheckJob[] = []
queue = upsertCheckJob(queue, { id: saveJobId('ord-1'), kind: 'save', orderId: 'ord-1', alsoComplete: false, failedAt: now, message: 'error', attempts: 1 })
queue = upsertCheckJob(queue, { id: saveJobId('ord-1'), kind: 'save', orderId: 'ord-1', alsoComplete: true, failedAt: now, message: 'error', attempts: 1 })
assert.equal(queue.length, 1)
assert.equal(queue[0].kind === 'save' && queue[0].alsoComplete, true)
queue = upsertCheckJob(queue, { id: deleteJobId('ord-1'), kind: 'delete', orderId: 'ord-1', failedAt: now, message: 'error', attempts: 1 })
assert.equal(queue.length, 1)
assert.equal(queue[0].kind, 'delete')
queue = dropCheckJobs(queue, 'ord-1')
assert.equal(queue.length, 0)
const memory = new Map<string, string>()
const storage = {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => { memory.set(key, value) },
}
storage.setItem('bubupop-check-queue-v1', JSON.stringify([{ id: 'save:old', kind: 'save', orderId: 'old', order: { ordererName: '비밀고객' } }]))
assert.equal(readCheckQueue(storage).length, 0)
assert.equal(storage.getItem('bubupop-check-queue-v1')?.includes('비밀고객'), false)
assert.equal(newPinAccepted('1234'), false)
assert.equal(newPinAccepted('123456'), true)

assert.equal(seoulNextMonthFirst('2026-12-09T16:00:00.000Z'), '2027-01-01') // 서울 12/10
assert.equal(seoulNextMonthFirst('2026-01-30T16:00:00.000Z'), '2026-02-01') // 서울 1/31
assert.equal(seoulNextMonthFirst('2026-02-27T16:00:00.000Z'), '2026-03-01') // 서울 2/28
assert.equal(seoulDateKey('2026-12-09T15:30:00.000Z'), '2026-12-10')

assert.equal(isBelowMinimum({ manageMode: 'quantity', qty: 2, minQty: 2 }), true)
assert.equal(isBelowMinimum({ manageMode: 'quantity', qty: 0, minQty: 0 }), true)
assert.equal(isBelowMinimum({ manageMode: 'quantity', qty: 0, minQty: null }), false)
assert.equal(isBelowMinimum({ manageMode: 'status', qty: 0, minQty: 2 }), false)

{
  const base = {
    id: 'cloth',
    manageMode: 'quantity' as const,
    qty: 2,
    minQty: 2,
    purchaseStatus: 'enough' as const,
    nextOrderDate: null,
    lastCheckedAt: null,
    updatedAt: now,
  }
  const low = applyInventoryAutoRules(base, now)
  assert.equal(low.item.purchaseStatus, 'order_now')
  assert.equal(low.logs.length, 1)
  const again = applyInventoryAutoRules(low.item, now)
  assert.equal(again.logs.length, 0)
  const statusOnly = applyInventoryAutoRules({ ...base, manageMode: 'status', purchaseStatus: 'enough' }, now)
  assert.equal(statusOnly.item.purchaseStatus, 'enough')
  const reservedKeep = applyInventoryAutoRules({
    ...base,
    purchaseStatus: 'order_reserved',
    nextOrderDate: '2027-01-01',
  }, now)
  assert.equal(reservedKeep.item.purchaseStatus, 'order_reserved')
  assert.match(reservedKeep.item.nextOrderDate || '', /2027-01-01/)
  const due = applyInventoryAutoRules({
    ...base,
    purchaseStatus: 'order_reserved',
    nextOrderDate: '2026-12-10',
  }, '2026-12-10T01:00:00.000Z')
  assert.equal(due.item.purchaseStatus, 'order_now')
  const orderingDue = applyInventoryAutoRules({
    ...base,
    purchaseStatus: 'order_reserved',
    nextOrderDate: '2026-12-01',
  }, now, { hasOpenOrder: true })
  assert.equal(orderingDue.item.purchaseStatus, 'order_reserved')
  const noMin = applyInventoryAutoRules({ ...base, minQty: null, qty: 1 }, now)
  assert.equal(noMin.item.purchaseStatus, 'enough')
  const zeroMin = applyInventoryAutoRules({ ...base, minQty: 0, qty: 0 }, now)
  assert.equal(zeroMin.item.purchaseStatus, 'order_now')
  const recoverKeep = applyInventoryAutoRules({ ...base, qty: 10, purchaseStatus: 'order_now' }, now)
  assert.equal(recoverKeep.item.purchaseStatus, 'order_now')
  assert.equal(recoverKeep.logs.length, 0)
}

assert.equal(resolveReservedOrderDate({
  nextStatus: 'order_reserved',
  prevStatus: 'enough',
  prevDate: '2026-06-01',
  now: '2026-12-10T01:00:00.000Z',
}), '2027-01-01')
assert.equal(resolveReservedOrderDate({
  nextStatus: 'order_reserved',
  prevStatus: 'order_reserved',
  prevDate: '2027-01-01',
  now: '2026-12-10T01:00:00.000Z',
}), '2027-01-01')
assert.equal(resolveReservedOrderDate({
  nextStatus: 'order_reserved',
  prevStatus: 'enough',
  explicitDate: '2026-12-25',
  prevDate: null,
  now: '2026-12-10T01:00:00.000Z',
}), '2026-12-25')

console.log('inventory checks ok')
