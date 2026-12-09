/**
 * 테스트 Supabase에서 v5.3 자동 주문/예약일 규칙을 검증한다.
 * 운영 .env 로는 실행하지 않는다. (.env.test.local 만 사용)
 *
 * 선행: 테스트 SQL Editor 에서 supabase-inventory-v5.3.sql 실행
 */
import fs from 'node:fs'

const root = 'C:/Users/USER/purchase-order-app'

function parse(text) {
  const out = {}
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const index = trimmed.indexOf('=')
    if (index < 0) continue
    out[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1).trim()
  }
  return out
}

function hostOf(value) {
  try {
    return new URL(value).host
  } catch {
    return ''
  }
}

const testEnv = parse(fs.readFileSync(`${root}/.env.test.local`, 'utf8'))
const prodEnv = parse(fs.readFileSync(`${root}/.env`, 'utf8'))
const base = (testEnv.VITE_SUPABASE_URL || '').replace(/\/+$/, '')
const key = testEnv.VITE_SUPABASE_ANON_KEY || ''
const pin = testEnv.VITE_SHOP_PIN || testEnv.SHOP_PIN || '246810'

if (!base || !key || hostOf(base) === hostOf(prodEnv.VITE_SUPABASE_URL || '')) {
  console.log('FAIL\tenv\trefused — test env only')
  process.exit(2)
}

const results = []
function record(name, status, detail = '') {
  results.push({ name, status, detail })
  console.log(`${status}\t${name}\t${detail}`.trimEnd())
}

async function call(path, { method = 'GET', body, token, prefer } = {}) {
  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
  }
  if (token) headers['x-shop-session'] = token
  if (prefer) headers.Prefer = prefer
  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}

async function rpc(name, body, token) {
  return call(`/rest/v1/rpc/${name}`, { method: 'POST', body, token })
}

const stamp = Date.now().toString(36)
const itemId = `test-v53-${stamp}`
const orderId = `test-v53-ord-${stamp}`
let token = ''

async function cleanup() {
  if (!token) return
  // orders/logs 는 select-only RLS. 열린 발주는 취소 후 자재만 삭제.
  const open = await call(`/rest/v1/inventory_orders?item_id=eq.${itemId}&status=in.(ordered,partial)&select=id`, { token })
  if (Array.isArray(open.json)) {
    for (const row of open.json) {
      await rpc('cancel_inventory_order', {
        p_order_id: row.id,
        p_request_key: `v53|cleanup|${row.id}|${Date.now()}`,
      }, token)
    }
  }
  await call(`/rest/v1/inventory_items?id=eq.${itemId}`, { method: 'DELETE', token })
  await call(`/rest/v1/inventory_items?id=eq.test-v53-status-${stamp}`, { method: 'DELETE', token })
}

try {
  const anonItems = await call('/rest/v1/inventory_items?select=id&limit=1')
  if (anonItems.status === 200 && Array.isArray(anonItems.json) && anonItems.json.length === 0) {
    record('anon-block', 'PASS', 'rows 0')
  } else if (anonItems.status === 401 || anonItems.status === 403) {
    record('anon-block', 'PASS', String(anonItems.status))
  } else {
    record('anon-block', 'FAIL', `${anonItems.status} rows=${Array.isArray(anonItems.json) ? anonItems.json.length : '?'}`)
  }

  const login = await rpc('verify_shop_pin', { p_pin: pin, p_device: `v53-verify-${stamp}` })
  token = typeof login.json === 'string' ? login.json : ''
  if (!token || token.startsWith('!')) {
    record('login', 'FAIL', String(login.json || login.status))
    process.exit(1)
  }
  record('login', 'PASS', 'session')

  const refreshProbe = await rpc('refresh_inventory_alerts', {}, token)
  if (refreshProbe.status !== 200) {
    record('v5.3-sql', 'FAIL', `refresh_inventory_alerts missing — apply supabase-inventory-v5.3.sql first (${refreshProbe.status} ${JSON.stringify(refreshProbe.json)})`)
    process.exit(1)
  }
  record('v5.3-sql', 'PASS', `changed=${refreshProbe.json?.changed ?? '?'}`)

  const save = await rpc('save_inventory_item', {
    p_item: {
      id: itemId,
      name: 'v53-min-test',
      spec: '',
      unit: '개',
      qty: 3,
      min_qty: 2,
      location: '',
      purchase_status: 'enough',
      manage_mode: 'quantity',
      order_qty: 1,
      unit_price: 1000,
      lead_days: null,
      next_order_date: null,
      last_checked_at: null,
      memo: 'v5.3 verify',
    },
    p_groups: [],
    p_qty_kind: 'keep',
    p_qty: null,
    p_request_key: `v53|new|${stamp}`,
  }, token)
  if (save.status !== 200 || save.json?.duplicate) {
    record('create-item', 'FAIL', JSON.stringify(save.json || save.status))
    process.exit(1)
  }
  record('create-item', 'PASS', save.json?.purchase_status || 'enough')

  const dropToMin = await rpc('apply_inventory_qty', {
    p_item_id: itemId,
    p_kind: 'delta',
    p_qty: -1,
    p_request_key: `v53|delta|${stamp}|-1`,
  }, token)
  if (dropToMin.json?.purchase_status !== 'order_now' || dropToMin.json?.auto !== 'min') {
    record('qty-3-to-2-auto', 'FAIL', JSON.stringify(dropToMin.json))
  } else {
    record('qty-3-to-2-auto', 'PASS', 'enough→order_now')
  }

  const refreshAgain = await rpc('refresh_inventory_alerts', {}, token)
  const logs1 = await call(`/rest/v1/inventory_logs?item_id=eq.${itemId}&kind=eq.status&note=like.auto:min*&select=id`, { token })
  const minLogs = Array.isArray(logs1.json) ? logs1.json.length : -1
  await rpc('refresh_inventory_alerts', {}, token)
  const logs2 = await call(`/rest/v1/inventory_logs?item_id=eq.${itemId}&kind=eq.status&note=like.auto:min*&select=id`, { token })
  const minLogs2 = Array.isArray(logs2.json) ? logs2.json.length : -1
  if (minLogs > 0 && minLogs === minLogs2) record('no-dup-refresh', 'PASS', `logs=${minLogs}`)
  else record('no-dup-refresh', 'FAIL', `${minLogs}→${minLogs2} refresh=${JSON.stringify(refreshAgain.json)}`)

  const setNullMin = await rpc('save_inventory_item', {
    p_item: {
      id: itemId,
      name: 'v53-min-test',
      unit: '개',
      qty: 1,
      min_qty: null,
      purchase_status: 'enough',
      manage_mode: 'quantity',
    },
    p_groups: [],
    p_qty_kind: 'correct',
    p_qty: 1,
    p_request_key: `v53|nullmin|${stamp}`,
  }, token)
  const afterNull = await call(`/rest/v1/inventory_items?id=eq.${itemId}&select=purchase_status,min_qty,qty`, { token })
  const nullRow = Array.isArray(afterNull.json) ? afterNull.json[0] : null
  if (nullRow?.purchase_status === 'enough' && nullRow?.min_qty == null) record('min-null-no-auto', 'PASS', '')
  else record('min-null-no-auto', 'FAIL', JSON.stringify({ save: setNullMin.json, row: nullRow }))

  const setZeroMin = await rpc('save_inventory_item', {
    p_item: {
      id: itemId,
      name: 'v53-min-test',
      unit: '개',
      qty: 0,
      min_qty: 0,
      purchase_status: 'enough',
      manage_mode: 'quantity',
    },
    p_groups: [],
    p_qty_kind: 'correct',
    p_qty: 0,
    p_request_key: `v53|zeromin|${stamp}`,
  }, token)
  if (setZeroMin.json?.purchase_status === 'order_now' || setZeroMin.json?.auto === 'min') {
    record('min-zero-auto', 'PASS', '')
  } else {
    const z = await call(`/rest/v1/inventory_items?id=eq.${itemId}&select=purchase_status,min_qty,qty`, { token })
    record('min-zero-auto', 'FAIL', JSON.stringify({ save: setZeroMin.json, row: z.json }))
  }

  const statusItem = `test-v53-status-${stamp}`
  await rpc('save_inventory_item', {
    p_item: {
      id: statusItem,
      name: 'v53-status',
      unit: '',
      qty: 1,
      min_qty: 5,
      purchase_status: 'enough',
      manage_mode: 'status',
    },
    p_groups: [],
    p_qty_kind: 'keep',
    p_qty: null,
    p_request_key: `v53|status|${stamp}`,
  }, token)
  await rpc('refresh_inventory_alerts', {}, token)
  const statusRow = await call(`/rest/v1/inventory_items?id=eq.${statusItem}&select=purchase_status`, { token })
  const st = Array.isArray(statusRow.json) ? statusRow.json[0]?.purchase_status : null
  if (st === 'enough') record('status-mode-no-auto', 'PASS', '')
  else record('status-mode-no-auto', 'FAIL', String(st))
  await call(`/rest/v1/inventory_items?id=eq.${statusItem}`, { method: 'DELETE', token })

  await rpc('save_inventory_item', {
    p_item: {
      id: itemId,
      name: 'v53-min-test',
      unit: '개',
      qty: 5,
      min_qty: 2,
      purchase_status: 'enough',
      manage_mode: 'quantity',
      next_order_date: null,
    },
    p_groups: [],
    p_qty_kind: 'correct',
    p_qty: 5,
    p_request_key: `v53|reset|${stamp}`,
  }, token)

  const reserved = await rpc('set_inventory_status', {
    p_item_id: itemId,
    p_status: 'order_reserved',
    p_request_key: `v53|reserved|${stamp}`,
  }, token)
  const reservedDate = reserved.json?.next_order_date
  const seoul = new Date().toLocaleString('en-CA', { timeZone: 'Asia/Seoul' }).slice(0, 10)
  const [y, m] = seoul.split('-').map(Number)
  const expectFirst = `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`
  if (reservedDate === expectFirst) record('reserved-next-month', 'PASS', reservedDate)
  else record('reserved-next-month', 'FAIL', `got=${reservedDate} expect=${expectFirst} body=${JSON.stringify(reserved.json)}`)

  const keep = await rpc('set_inventory_status', {
    p_item_id: itemId,
    p_status: 'order_reserved',
    p_request_key: `v53|reserved2|${stamp}`,
  }, token)
  if (keep.json?.next_order_date === reservedDate) record('reserved-date-stable', 'PASS', reservedDate)
  else record('reserved-date-stable', 'FAIL', JSON.stringify(keep.json))

  const custom = await rpc('save_inventory_item', {
    p_item: {
      id: itemId,
      name: 'v53-min-test',
      unit: '개',
      qty: 5,
      min_qty: 2,
      purchase_status: 'order_reserved',
      manage_mode: 'quantity',
      next_order_date: '2026-12-25',
    },
    p_groups: [],
    p_qty_kind: 'keep',
    p_qty: null,
    p_request_key: `v53|customdate|${stamp}`,
  }, token)
  if (custom.json?.next_order_date === '2026-12-25' || (await call(`/rest/v1/inventory_items?id=eq.${itemId}&select=next_order_date`, { token })).json?.[0]?.next_order_date === '2026-12-25') {
    record('explicit-date', 'PASS', '2026-12-25')
  } else {
    record('explicit-date', 'FAIL', JSON.stringify(custom.json))
  }

  await rpc('save_inventory_item', {
    p_item: {
      id: itemId,
      name: 'v53-min-test',
      unit: '개',
      qty: 5,
      min_qty: 2,
      purchase_status: 'order_reserved',
      manage_mode: 'quantity',
      next_order_date: '2020-01-01',
    },
    p_groups: [],
    p_qty_kind: 'keep',
    p_qty: null,
    p_request_key: `v53|pastdue|${stamp}`,
  }, token)
  const due = await rpc('refresh_inventory_alerts', {}, token)
  const dueRow = await call(`/rest/v1/inventory_items?id=eq.${itemId}&select=purchase_status`, { token })
  if (dueRow.json?.[0]?.purchase_status === 'order_now') record('due-to-order-now', 'PASS', JSON.stringify(due.json))
  else record('due-to-order-now', 'FAIL', JSON.stringify(dueRow.json))

  await rpc('set_inventory_status', {
    p_item_id: itemId,
    p_status: 'order_now',
    p_request_key: `v53|ordernow|${stamp}`,
  }, token)
  const placed = await rpc('place_inventory_order', {
    p_order_id: orderId,
    p_item_id: itemId,
    p_supplier_id: null,
    p_supplier_name: '시험거래처',
    p_qty: 2,
    p_unit_price: 1000,
    p_expected_at: null,
    p_note: '',
    p_request_key: `v53|place|${stamp}`,
  }, token)
  await rpc('save_inventory_item', {
    p_item: {
      id: itemId,
      name: 'v53-min-test',
      unit: '개',
      qty: 1,
      min_qty: 2,
      purchase_status: 'ordering',
      manage_mode: 'quantity',
      next_order_date: '2020-01-01',
    },
    p_groups: [],
    p_qty_kind: 'correct',
    p_qty: 1,
    p_request_key: `v53|ordering-low|${stamp}`,
  }, token)
  await rpc('refresh_inventory_alerts', {}, token)
  const orderingRow = await call(`/rest/v1/inventory_items?id=eq.${itemId}&select=purchase_status`, { token })
  if (orderingRow.json?.[0]?.purchase_status === 'ordering' && placed.status === 200) {
    record('ordering-protected', 'PASS', '')
  } else {
    record('ordering-protected', 'FAIL', JSON.stringify({ placed: placed.json, row: orderingRow.json }))
  }

  const partial = await rpc('receive_inventory_order', {
    p_order_id: orderId,
    p_qty: 1,
    p_request_key: `v53|recv-partial|${stamp}`,
  }, token)
  const afterPartial = await call(`/rest/v1/inventory_items?id=eq.${itemId}&select=purchase_status,qty`, { token })
  if (partial.json?.status === 'partial' && afterPartial.json?.[0]?.purchase_status === 'ordering') {
    record('partial-receive', 'PASS', JSON.stringify(afterPartial.json?.[0]))
  } else {
    record('partial-receive', 'FAIL', JSON.stringify({ partial: partial.json, row: afterPartial.json }))
  }

  const full = await rpc('receive_inventory_order', {
    p_order_id: orderId,
    p_qty: 1,
    p_request_key: `v53|recv-full|${stamp}`,
  }, token)
  const afterFull = await call(`/rest/v1/inventory_items?id=eq.${itemId}&select=purchase_status,qty`, { token })
  // qty was 1 +1 partial +1 full = 3, min 2 → enough then maybe stay enough if 3>2
  if (full.json?.status === 'received' && afterFull.json?.[0]?.purchase_status === 'enough') {
    record('full-receive', 'PASS', JSON.stringify(afterFull.json?.[0]))
  } else if (full.json?.status === 'received' && afterFull.json?.[0]?.purchase_status === 'order_now') {
    record('full-receive', 'PASS', `auto-min after receive ${JSON.stringify(afterFull.json?.[0])}`)
  } else {
    record('full-receive', 'FAIL', JSON.stringify({ full: full.json, row: afterFull.json }))
  }

  const alert = await rpc('refresh_inventory_alerts', {}, token)
  if (typeof alert.json?.urgent === 'number' && typeof alert.json?.reserved === 'number') {
    record('alert-counts', 'PASS', JSON.stringify(alert.json))
  } else {
    record('alert-counts', 'FAIL', JSON.stringify(alert.json))
  }

  const failCount = results.filter(row => row.status === 'FAIL').length
  console.log(`\n${failCount === 0 ? 'ALL PASS' : 'HAS FAIL'} (${results.length} checks, ${failCount} fail)`)
  process.exit(failCount === 0 ? 0 : 1)
} finally {
  await cleanup()
}
