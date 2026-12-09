import assert from 'node:assert/strict'

function seoulDateKey(now = new Date()) {
  const date = typeof now === 'string' ? new Date(now) : now
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

function seoulNextMonthFirst(now = new Date()) {
  const key = seoulDateKey(now)
  const [year, month] = key.split('-').map(Number)
  const nextYear = month === 12 ? year + 1 : year
  const nextMonth = month === 12 ? 1 : month + 1
  return `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`
}

function isBelowMinimum(item) {
  return item.manageMode === 'quantity' && item.minQty != null && item.qty != null && item.qty <= item.minQty
}

function applyInventoryAutoRules(item, now, opts = {}) {
  let next = { ...item }
  const logs = []
  const today = seoulDateKey(now)
  const hasOpen = opts.hasOpenOrder ?? false
  if (next.purchaseStatus === 'order_reserved' && next.nextOrderDate && next.nextOrderDate <= today && !hasOpen) {
    next = { ...next, purchaseStatus: 'order_now', updatedAt: now }
    logs.push('due')
  }
  if (isBelowMinimum(next) && next.purchaseStatus === 'enough') {
    next = { ...next, purchaseStatus: 'order_now', updatedAt: now }
    logs.push('min')
  }
  return { item: next, logs }
}

function resolveReservedOrderDate(input) {
  if (input.nextStatus !== 'order_reserved') return input.prevDate
  if (input.explicitDate) return input.explicitDate
  if (input.prevStatus === 'order_reserved' && input.prevDate) return input.prevDate
  return seoulNextMonthFirst(input.now)
}

assert.equal(seoulNextMonthFirst('2026-12-09T16:00:00.000Z'), '2027-01-01')
assert.equal(seoulNextMonthFirst('2026-01-30T16:00:00.000Z'), '2026-02-01')
assert.equal(seoulNextMonthFirst('2026-02-27T16:00:00.000Z'), '2026-03-01')
assert.equal(seoulDateKey('2026-12-09T15:30:00.000Z'), '2026-12-10')
assert.equal(isBelowMinimum({ manageMode: 'quantity', qty: 2, minQty: 2 }), true)
assert.equal(isBelowMinimum({ manageMode: 'quantity', qty: 0, minQty: null }), false)
assert.equal(isBelowMinimum({ manageMode: 'status', qty: 0, minQty: 2 }), false)

const now = '2026-12-10T01:00:00.000Z'
const base = { id: 'x', manageMode: 'quantity', qty: 2, minQty: 2, purchaseStatus: 'enough', nextOrderDate: null, updatedAt: now }
assert.equal(applyInventoryAutoRules(base, now).item.purchaseStatus, 'order_now')
assert.equal(applyInventoryAutoRules({ ...base, purchaseStatus: 'order_now' }, now).logs.length, 0)
assert.equal(applyInventoryAutoRules({ ...base, manageMode: 'status' }, now).item.purchaseStatus, 'enough')
assert.equal(applyInventoryAutoRules({ ...base, purchaseStatus: 'order_reserved', nextOrderDate: '2027-01-01' }, now).item.purchaseStatus, 'order_reserved')
assert.equal(applyInventoryAutoRules({ ...base, purchaseStatus: 'order_reserved', nextOrderDate: '2026-12-10' }, now).item.purchaseStatus, 'order_now')
assert.equal(applyInventoryAutoRules({ ...base, purchaseStatus: 'order_reserved', nextOrderDate: '2026-12-01' }, now, { hasOpenOrder: true }).item.purchaseStatus, 'order_reserved')
assert.equal(applyInventoryAutoRules({ ...base, minQty: null, qty: 1 }, now).item.purchaseStatus, 'enough')
assert.equal(applyInventoryAutoRules({ ...base, minQty: 0, qty: 0 }, now).item.purchaseStatus, 'order_now')
assert.equal(resolveReservedOrderDate({ nextStatus: 'order_reserved', prevStatus: 'enough', prevDate: '2026-06-01', now }), '2027-01-01')
assert.equal(resolveReservedOrderDate({ nextStatus: 'order_reserved', prevStatus: 'order_reserved', prevDate: '2027-01-01', now }), '2027-01-01')
assert.equal(resolveReservedOrderDate({ nextStatus: 'order_reserved', prevStatus: 'enough', explicitDate: '2026-12-25', prevDate: null, now }), '2026-12-25')

console.log('v5.3 rules unit ok')
