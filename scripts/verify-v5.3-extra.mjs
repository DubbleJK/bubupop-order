/**
 * v5.3 추가 검증: 발주 취소, 중복 발주, 탭 색/건수, 익명 RPC, 구매이력 회귀, 정리
 * 테스트 .env.test.local 만 사용. 운영 금지.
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
  try { return new URL(value).host } catch { return '' }
}

const testEnv = parse(fs.readFileSync(`${root}/.env.test.local`, 'utf8'))
const prodEnv = parse(fs.readFileSync(`${root}/.env`, 'utf8'))
const base = (testEnv.VITE_SUPABASE_URL || '').replace(/\/+$/, '')
const key = testEnv.VITE_SUPABASE_ANON_KEY || ''
const pin = testEnv.VITE_SHOP_PIN || testEnv.SHOP_PIN || '246810'

if (!base || !key || hostOf(base) === hostOf(prodEnv.VITE_SUPABASE_URL || '')) {
  console.log('FAIL\tenv\trefused')
  process.exit(2)
}

const results = []
function record(name, status, detail = '') {
  results.push({ name, status, detail })
  console.log(`${status}\t${name}\t${detail}`.trimEnd())
}

async function call(path, { method = 'GET', body, token } = {}) {
  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
  }
  if (token) headers['x-shop-session'] = token
  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { json = null }
  return { status: response.status, json, text }
}

async function rpc(name, body = {}, token) {
  return call(`/rest/v1/rpc/${name}`, { method: 'POST', body, token })
}

function stockTabAlert(items) {
  const seen = new Set()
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

const stamp = Date.now().toString(36)
const ids = {
  a: `test-v53x-a-${stamp}`,
  b: `test-v53x-b-${stamp}`,
  c: `test-v53x-c-${stamp}`,
  ord1: `test-v53x-ord1-${stamp}`,
  ord2: `test-v53x-ord2-${stamp}`,
}
let token = ''

async function saveItem(partial, requestKey) {
  return rpc('save_inventory_item', {
    p_item: {
      name: partial.name || 'v53x',
      unit: '개',
      spec: '',
      location: '',
      manage_mode: 'quantity',
      order_qty: 1,
      unit_price: 1000,
      lead_days: null,
      last_checked_at: null,
      memo: 'v5.3 extra verify',
      next_order_date: null,
      ...partial,
    },
    p_groups: partial.groups || [],
    p_qty_kind: partial.qtyKind || 'keep',
    p_qty: partial.qty ?? null,
    p_request_key: requestKey,
  }, token)
}

async function cleanup() {
  if (!token) return
  for (const itemId of [ids.a, ids.b, ids.c]) {
    const open = await call(`/rest/v1/inventory_orders?item_id=eq.${itemId}&status=in.(ordered,partial)&select=id`, { token })
    if (Array.isArray(open.json)) {
      for (const row of open.json) {
        await rpc('cancel_inventory_order', {
          p_order_id: row.id,
          p_request_key: `v53x|cleanup|${row.id}|${Date.now()}`,
        }, token)
      }
    }
    await call(`/rest/v1/inventory_items?id=eq.${itemId}`, { method: 'DELETE', token })
  }
  // leftover test-v53* from interrupted runs
  const leftovers = await call(`/rest/v1/inventory_items?id=like.test-v53*&select=id`, { token })
  if (Array.isArray(leftovers.json)) {
    for (const row of leftovers.json) {
      const open = await call(`/rest/v1/inventory_orders?item_id=eq.${row.id}&status=in.(ordered,partial)&select=id`, { token })
      if (Array.isArray(open.json)) {
        for (const ord of open.json) {
          await rpc('cancel_inventory_order', {
            p_order_id: ord.id,
            p_request_key: `v53x|leftover|${ord.id}|${Date.now()}`,
          }, token)
        }
      }
      await call(`/rest/v1/inventory_items?id=eq.${row.id}`, { method: 'DELETE', token })
    }
    record('cleanup-leftover-items', 'PASS', `removed ${leftovers.json.length}`)
  } else {
    record('cleanup-leftover-items', 'PASS', 'none')
  }
}

try {
  // --- 익명 RPC 차단 (신규 포함) ---
  for (const [name, body] of [
    ['refresh_inventory_alerts', {}],
    ['apply_inventory_auto_rules', { p_item_id: 'x' }],
    ['apply_inventory_qty', { p_item_id: 'x', p_kind: 'delta', p_qty: 1, p_request_key: 'anon' }],
    ['set_inventory_status', { p_item_id: 'x', p_status: 'enough', p_request_key: 'anon' }],
    ['save_inventory_item', { p_item: { id: 'x' }, p_groups: [], p_qty_kind: 'keep', p_qty: null, p_request_key: '' }],
  ]) {
    const res = await rpc(name, body)
    const msg = String(res.json?.message || res.text || '')
    const code = res.json?.code || ''
    const loginRequired = msg.includes('로그인')
    const denied = res.status >= 400 || code === '42501' || code === 'PGRST202' || /permission denied|Could not find the function/i.test(msg)
    // 내부 헬퍼는 성공 JSON을 반환하면 안 된다 (세션 없이 changed 등).
    const leaked = name === 'apply_inventory_auto_rules' && res.status === 200 && res.json && typeof res.json === 'object' && 'changed' in res.json && !loginRequired
    if (leaked) record(`anon-rpc:${name}`, 'FAIL', `callable without session: ${JSON.stringify(res.json)}`)
    else if (denied || loginRequired) record(`anon-rpc:${name}`, 'PASS', `${res.status} ${code || msg.slice(0, 60)}`)
    else record(`anon-rpc:${name}`, 'FAIL', JSON.stringify(res.json || res.status))
  }

  // raise exception '로그인이 필요합니다' → usually 400 with message
  const anonRefresh = await rpc('refresh_inventory_alerts', {})
  if (anonRefresh.status !== 200 || String(anonRefresh.json?.message || '').includes('로그인')) {
    record('anon-refresh-login-required', 'PASS', `${anonRefresh.status} ${anonRefresh.json?.message || anonRefresh.json?.code || ''}`)
  } else {
    record('anon-refresh-login-required', 'FAIL', JSON.stringify(anonRefresh.json))
  }

  const anonOrders = await call('/rest/v1/orders?select=id&limit=1')
  if (anonOrders.status === 200 && Array.isArray(anonOrders.json) && anonOrders.json.length === 0) {
    record('anon-orders-block', 'PASS', 'rows 0')
  } else if (anonOrders.status === 401 || anonOrders.status === 403) {
    record('anon-orders-block', 'PASS', String(anonOrders.status))
  } else {
    record('anon-orders-block', 'FAIL', `${anonOrders.status} ${JSON.stringify(anonOrders.json)}`)
  }

  // --- 로그인 ---
  const wrong = await rpc('verify_shop_pin', { p_pin: '000000', p_device: `v53x-bad-${stamp}` })
  if (typeof wrong.json === 'string' && wrong.json.startsWith('!')) record('auth-wrong-pin', 'PASS', wrong.json.slice(0, 40))
  else record('auth-wrong-pin', 'FAIL', JSON.stringify(wrong.json))

  const login = await rpc('verify_shop_pin', { p_pin: pin, p_device: `v53x-${stamp}` })
  token = typeof login.json === 'string' ? login.json : ''
  if (!token || token.startsWith('!')) {
    record('login', 'FAIL', String(login.json))
    process.exit(1)
  }
  record('login', 'PASS', '')
  const ok = await rpc('shop_session_ok', {}, token)
  record('session-ok', ok.json === true ? 'PASS' : 'FAIL', String(ok.json))

  // --- 자재 준비: A 바로주문, B 예약, C 충분(중복 그룹 링크용으로 상태만) ---
  await saveItem({ id: ids.a, name: 'v53x-urgent', qty: 1, min_qty: 2, purchase_status: 'enough', qtyKind: 'correct' }, `v53x|a|${stamp}`)
  await saveItem({ id: ids.b, name: 'v53x-reserved', qty: 10, min_qty: 1, purchase_status: 'order_reserved', next_order_date: '2099-01-01', qtyKind: 'correct' }, `v53x|b|${stamp}`)
  await saveItem({ id: ids.c, name: 'v53x-enough', qty: 10, min_qty: 1, purchase_status: 'enough', qtyKind: 'correct' }, `v53x|c|${stamp}`)

  // A should auto to order_now from enough+below min on save
  const aRow = await call(`/rest/v1/inventory_items?id=eq.${ids.a}&select=purchase_status,qty,min_qty`, { token })
  if (aRow.json?.[0]?.purchase_status === 'order_now') record('min-auto-on-save', 'PASS', '')
  else record('min-auto-on-save', 'FAIL', JSON.stringify(aRow.json))

  // 탭 건수: 서버 refresh + 클라이언트 dedupe 규칙
  const refresh = await rpc('refresh_inventory_alerts', {}, token)
  const items = await call(`/rest/v1/inventory_items?id=in.(${ids.a},${ids.b},${ids.c})&select=id,purchase_status`, { token })
  const rows = Array.isArray(items.json) ? items.json : []
  // 동일 자재 중복 집계 방지: 같은 id를 두 번 넣어도 count 1
  const duplicated = [...rows, ...rows].map(r => ({ id: r.id, purchaseStatus: r.purchase_status }))
  const alert = stockTabAlert(duplicated)
  const serverUrgent = refresh.json?.urgent
  const serverReserved = refresh.json?.reserved
  const localUrgent = rows.filter(r => r.purchase_status === 'order_now').length
  const localReserved = rows.filter(r => r.purchase_status === 'order_reserved').length
  if (alert.tone === 'urgent' && alert.count === localUrgent && localUrgent >= 1) {
    record('tab-urgent-tone', 'PASS', `count=${alert.count} serverUrgent=${serverUrgent}`)
  } else {
    record('tab-urgent-tone', 'FAIL', JSON.stringify({ alert, rows, refresh: refresh.json }))
  }

  // 예약만 있는 상태 만들기: A를 enough로 올리되 min 이상
  await saveItem({ id: ids.a, name: 'v53x-urgent', qty: 5, min_qty: 2, purchase_status: 'enough', qtyKind: 'correct' }, `v53x|a2|${stamp}`)
  await rpc('set_inventory_status', { p_item_id: ids.a, p_status: 'enough', p_request_key: `v53x|a-enough|${stamp}` }, token)
  // still below? qty 5 min 2 → enough stays
  const onlyReserved = stockTabAlert([
    { id: ids.a, purchaseStatus: 'enough' },
    { id: ids.b, purchaseStatus: 'order_reserved' },
    { id: ids.b, purchaseStatus: 'order_reserved' },
  ])
  if (onlyReserved.tone === 'reserved' && onlyReserved.count === 1) record('tab-reserved-tone-dedupe', 'PASS', '')
  else record('tab-reserved-tone-dedupe', 'FAIL', JSON.stringify(onlyReserved))

  const none = stockTabAlert([{ id: ids.c, purchaseStatus: 'enough' }])
  if (none.tone === 'default' && none.count === 0) record('tab-default-tone', 'PASS', '')
  else record('tab-default-tone', 'FAIL', JSON.stringify(none))

  // --- 중복 발주 방지 ---
  await rpc('set_inventory_status', { p_item_id: ids.c, p_status: 'order_now', p_request_key: `v53x|c-now|${stamp}` }, token)
  const place1 = await rpc('place_inventory_order', {
    p_order_id: ids.ord1,
    p_item_id: ids.c,
    p_supplier_id: null,
    p_supplier_name: '시험',
    p_qty: 2,
    p_unit_price: 1000,
    p_expected_at: null,
    p_note: '',
    p_request_key: `v53x|place1|${stamp}`,
  }, token)
  const place2 = await rpc('place_inventory_order', {
    p_order_id: ids.ord2,
    p_item_id: ids.c,
    p_supplier_id: null,
    p_supplier_name: '시험2',
    p_qty: 1,
    p_unit_price: 1000,
    p_expected_at: null,
    p_note: '',
    p_request_key: `v53x|place2|${stamp}`,
  }, token)
  if (place1.status === 200 && !place1.json?.duplicate && place2.status >= 400) {
    record('dup-order-prevent', 'PASS', String(place2.json?.message || place2.status))
  } else {
    record('dup-order-prevent', 'FAIL', JSON.stringify({ place1: place1.json, place2: place2.json, s2: place2.status }))
  }

  // --- 부분 입고 후 발주 취소 ---
  const partial = await rpc('receive_inventory_order', {
    p_order_id: ids.ord1,
    p_qty: 1,
    p_request_key: `v53x|partial|${stamp}`,
  }, token)
  const mid = await call(`/rest/v1/inventory_items?id=eq.${ids.c}&select=purchase_status,qty`, { token })
  if (partial.json?.status === 'partial' && mid.json?.[0]?.purchase_status === 'ordering') {
    record('partial-keeps-ordering', 'PASS', JSON.stringify(mid.json?.[0]))
  } else {
    record('partial-keeps-ordering', 'FAIL', JSON.stringify({ partial: partial.json, mid: mid.json }))
  }

  const cancel = await rpc('cancel_inventory_order', {
    p_order_id: ids.ord1,
    p_request_key: `v53x|cancel|${stamp}`,
  }, token)
  const afterCancel = await call(`/rest/v1/inventory_items?id=eq.${ids.c}&select=purchase_status,qty`, { token })
  // ordering → order_now on cancel; qty kept (partial already added)
  if (cancel.status === 200 && !cancel.json?.duplicate && afterCancel.json?.[0]?.purchase_status === 'order_now') {
    record('cancel-to-order-now', 'PASS', JSON.stringify(afterCancel.json?.[0]))
  } else {
    record('cancel-to-order-now', 'FAIL', JSON.stringify({ cancel: cancel.json, row: afterCancel.json }))
  }

  // --- 예약일 도래 + 발주중이면 보호 ---
  await saveItem({
    id: ids.b,
    name: 'v53x-reserved',
    qty: 10,
    min_qty: 1,
    purchase_status: 'order_reserved',
    next_order_date: '2020-01-01',
    qtyKind: 'keep',
  }, `v53x|b-due|${stamp}`)
  // place order while forcing status - need order_now first then place
  await rpc('set_inventory_status', { p_item_id: ids.b, p_status: 'order_now', p_request_key: `v53x|b-now|${stamp}` }, token)
  const placeB = await rpc('place_inventory_order', {
    p_order_id: `test-v53x-ordB-${stamp}`,
    p_item_id: ids.b,
    p_supplier_id: null,
    p_supplier_name: '시험',
    p_qty: 1,
    p_unit_price: 500,
    p_expected_at: null,
    p_note: '',
    p_request_key: `v53x|placeB|${stamp}`,
  }, token)
  // manually set reserved+past while ordering via save (simulates stale date)
  await saveItem({
    id: ids.b,
    name: 'v53x-reserved',
    qty: 10,
    min_qty: 1,
    purchase_status: 'ordering',
    next_order_date: '2020-01-01',
    qtyKind: 'keep',
  }, `v53x|b-ord-due|${stamp}`)
  await rpc('refresh_inventory_alerts', {}, token)
  const bRow = await call(`/rest/v1/inventory_items?id=eq.${ids.b}&select=purchase_status`, { token })
  if (placeB.status === 200 && bRow.json?.[0]?.purchase_status === 'ordering') {
    record('due-while-ordering-protected', 'PASS', '')
  } else {
    record('due-while-ordering-protected', 'FAIL', JSON.stringify({ placeB: placeB.json, b: bRow.json }))
  }
  await rpc('cancel_inventory_order', {
    p_order_id: `test-v53x-ordB-${stamp}`,
    p_request_key: `v53x|cancelB|${stamp}`,
  }, token)

  // --- 예약일 도래 → order_now ---
  await saveItem({
    id: ids.b,
    name: 'v53x-reserved',
    qty: 10,
    min_qty: 1,
    purchase_status: 'order_reserved',
    next_order_date: '2020-02-01',
    qtyKind: 'keep',
  }, `v53x|b-due2|${stamp}`)
  const dueRefresh = await rpc('refresh_inventory_alerts', {}, token)
  const bDue = await call(`/rest/v1/inventory_items?id=eq.${ids.b}&select=purchase_status`, { token })
  if (bDue.json?.[0]?.purchase_status === 'order_now') record('due-converts', 'PASS', JSON.stringify(dueRefresh.json))
  else record('due-converts', 'FAIL', JSON.stringify(bDue.json))

  // --- 구매 이력/패턴 데이터 접근 회귀 ---
  const ordersHist = await call(`/rest/v1/inventory_orders?item_id=eq.${ids.c}&select=id,qty_ordered,unit_price,status,ordered_at&order=ordered_at.desc`, { token })
  if (Array.isArray(ordersHist.json) && ordersHist.json.length >= 1 && ordersHist.json[0].unit_price === 1000) {
    record('purchase-history', 'PASS', `orders=${ordersHist.json.length}`)
  } else {
    record('purchase-history', 'FAIL', JSON.stringify(ordersHist.json))
  }
  const logs = await call(`/rest/v1/inventory_logs?item_id=eq.${ids.c}&select=id,kind,note&order=created_at.desc&limit=10`, { token })
  if (Array.isArray(logs.json) && logs.json.some(l => l.kind === 'order' || l.kind === 'cancel' || l.kind === 'receive')) {
    record('change-logs', 'PASS', `kinds=${[...new Set(logs.json.map(l => l.kind))].join(',')}`)
  } else {
    record('change-logs', 'FAIL', JSON.stringify(logs.json))
  }

  // 클라이언트 구매 패턴/기본그룹 코드 보존 (정적)
  const viewSrc = fs.readFileSync(`${root}/src/InventoryView.tsx`, 'utf8')
  const opsSrc = fs.readFileSync(`${root}/src/lib/inventoryOps.ts`, 'utf8')
  const checksSrc = fs.readFileSync(`${root}/src/lib/inventoryChecks.ts`, 'utf8')
  const hasPatterns = [
    'averageCycleDays',
    'averageDeliveryDays',
    'DEFAULT_GROUP_KEY',
    'bubupop.inventory.defaultGroup',
    '다음 예상 주문일',
  ].every(s => viewSrc.includes(s) || opsSrc.includes(s))
  // soft check phrases in view
  const patternUi = viewSrc.includes('averageCycleDays') && viewSrc.includes('DEFAULT_GROUP_KEY') && opsSrc.includes('averageDeliveryDays')
  record('purchase-pattern-code', patternUi && checksSrc.includes('stockTabAlert') ? 'PASS' : 'FAIL', '')
  record('device-default-group-code', viewSrc.includes('bubupop.inventory.defaultGroup') ? 'PASS' : 'FAIL', '')

  // unit helpers still match
  try {
    const { execSync } = await import('node:child_process')
    execSync('node scripts/v5.3-rules-unit.mjs', { cwd: root, stdio: 'pipe' })
    record('unit-rules', 'PASS', '')
  } catch (e) {
    record('unit-rules', 'FAIL', String(e.message || e))
  }

  // SQL 재실행 안전성: 마이그레이션이 테이블을 비우지 않음 (함수 본문의 그룹 링크 delete 는 허용)
  const sql = fs.readFileSync(`${root}/supabase-inventory-v5.3.sql`, 'utf8')
  const idempotent = /create or replace function/i.test(sql)
    && !/\bdrop table\b/i.test(sql)
    && !/\btruncate\b/i.test(sql)
    && !/\bdelete from public\.inventory_items\b/i.test(sql)
    && !/\bdelete from public\.inventory_orders\b/i.test(sql)
    && sql.includes('테스트 Supabase 프로젝트만')
  record('sql-rerun-safe-static', idempotent ? 'PASS' : 'FAIL', '')

  // 운영 호스트와 테스트 호스트 분리 재확인
  record('env-isolation', hostOf(base) !== hostOf(prodEnv.VITE_SUPABASE_URL || '') ? 'PASS' : 'FAIL', hostOf(base))

  const failCount = results.filter(r => r.status === 'FAIL').length
  console.log(`\n${failCount === 0 ? 'ALL PASS' : 'HAS FAIL'} (${results.length} checks, ${failCount} fail)`)
  process.exitCode = failCount === 0 ? 0 : 1
} finally {
  await cleanup()
  // confirm cleanup
  if (token) {
    const left = await call(`/rest/v1/inventory_items?id=like.test-v53*&select=id`, { token })
    const n = Array.isArray(left.json) ? left.json.length : -1
    record('cleanup-confirm', n === 0 ? 'PASS' : 'FAIL', `left=${n}`)
    if (n !== 0) process.exitCode = 1
  }
}
