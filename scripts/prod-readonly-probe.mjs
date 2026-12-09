/**
 * 운영 Supabase 읽기 전용 점검.
 * - .env (운영) 만 사용. .env.test.local 혼입 금지.
 * - 행 내용(고객명 등)은 출력·저장하지 않는다. 건수·존재 여부만.
 * - INSERT/UPDATE/DELETE/SQL 실행 없음.
 *
 * 선택: 환경변수 PROD_SHOP_PIN 이 있으면 세션으로 건수만 확인.
 * 결과는 인자 --out=경로 가 있을 때만 JSON 저장 (Git 밖 경로 권장).
 */
import fs from 'node:fs'
import path from 'node:path'

const root = 'C:/Users/USER/purchase-order-app'
const outArg = process.argv.find(a => a.startsWith('--out='))
const outPath = outArg ? outArg.slice(6) : ''

function parse(text) {
  const out = {}
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const i = t.indexOf('=')
    if (i < 0) continue
    out[t.slice(0, i).trim()] = t.slice(i + 1).trim()
  }
  return out
}

function hostOf(value) {
  try { return new URL(value).host } catch { return '' }
}

const prod = parse(fs.readFileSync(`${root}/.env`, 'utf8'))
const test = parse(fs.readFileSync(`${root}/.env.test.local`, 'utf8'))
const base = (prod.VITE_SUPABASE_URL || '').replace(/\/+$/, '')
const key = prod.VITE_SUPABASE_ANON_KEY || ''
const prodHost = hostOf(base)
const testHost = hostOf(test.VITE_SUPABASE_URL || '')

if (!base || !key) {
  console.error('FAIL missing prod env')
  process.exit(2)
}
if (prodHost && testHost && prodHost === testHost) {
  console.error('FAIL prod and test hosts are identical — refuse')
  process.exit(2)
}

async function call(path, { method = 'GET', body, token } = {}) {
  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    Prefer: 'count=exact',
  }
  if (token) headers['x-shop-session'] = token
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { json = null }
  const contentRange = res.headers.get('content-range') || ''
  const countMatch = contentRange.match(/\/(\d+|\*)/)
  const count = countMatch && countMatch[1] !== '*' ? Number(countMatch[1]) : null
  return { status: res.status, json, count, contentRange }
}

async function rpc(name, body = {}, token) {
  return call(`/rest/v1/rpc/${name}`, { method: 'POST', body, token })
}

const report = {
  at: new Date().toISOString(),
  prodHost,
  testHost,
  hostsDiffer: prodHost !== testHost,
  anon: {},
  rpcs: {},
  session: { used: false },
  counts: {},
  inventoryPresent: null,
  notes: [],
}

// 익명: 고객 행이 보이면 안 됨
for (const table of ['orders', 'order_money', 'inventory_items', 'inventory_orders', 'shop_sessions']) {
  const res = await call(`/rest/v1/${table}?select=id&limit=1`)
  const rows = Array.isArray(res.json) ? res.json.length : null
  report.anon[table] = {
    status: res.status,
    rowSample: rows,
    totalHint: res.count,
    blockedOrEmpty: res.status >= 400 || rows === 0,
  }
}

for (const name of [
  'shop_session_ok',
  'verify_shop_pin',
  'refresh_inventory_alerts',
  'apply_inventory_auto_rules',
  'apply_inventory_qty',
  'save_inventory_item',
]) {
  const res = await rpc(name, name === 'verify_shop_pin' ? { p_pin: '', p_device: 'probe' } : name === 'shop_session_ok' || name === 'refresh_inventory_alerts' ? {} : { p_item_id: '_' })
  report.rpcs[name] = {
    status: res.status,
    code: res.json?.code || null,
    message: typeof res.json === 'string' ? res.json.slice(0, 40) : String(res.json?.message || '').slice(0, 80),
  }
}

const pin = process.env.PROD_SHOP_PIN || ''
if (pin) {
  report.session.used = true
  const login = await rpc('verify_shop_pin', { p_pin: pin, p_device: 'prod-probe-readonly' })
  const token = typeof login.json === 'string' ? login.json : ''
  if (!token || token.startsWith('!')) {
    report.session.ok = false
    report.session.detail = typeof login.json === 'string' ? login.json.slice(0, 40) : String(login.status)
  } else {
    report.session.ok = true
    const sessionOk = await rpc('shop_session_ok', {}, token)
    report.session.shop_session_ok = sessionOk.json === true
    for (const table of ['orders', 'order_money']) {
      const res = await call(`/rest/v1/${table}?select=id&limit=1`, { token })
      report.counts[table] = { status: res.status, total: res.count }
    }
    for (const table of [
      'inventory_items', 'inventory_orders', 'inventory_logs', 'inventory_groups',
      'inventory_suppliers', 'inventory_categories',
    ]) {
      const res = await call(`/rest/v1/${table}?select=id&limit=1`, { token })
      report.counts[table] = {
        status: res.status,
        total: res.count,
        missing: res.status === 404 || res.json?.code === 'PGRST205' || String(res.json?.message || '').includes('does not exist'),
      }
    }
    const inv = report.counts.inventory_items
    report.inventoryPresent = inv && !inv.missing && inv.status === 200
    const refresh = await rpc('refresh_inventory_alerts', {}, token)
    report.rpcs.refresh_inventory_alerts_authed = {
      status: refresh.status,
      code: refresh.json?.code || null,
      hasBody: refresh.json != null,
    }
  }
} else {
  report.notes.push('PROD_SHOP_PIN not set — authenticated counts skipped. Use Supabase Dashboard backup + optional PIN probe.')
}

report.notes.push('No row payloads (customer fields) were written.')
report.notes.push('Do not commit this report if it was produced with production PIN counts to a public repo; keep on local disk only.')

const text = JSON.stringify(report, null, 2)
console.log(text)
if (outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  fs.writeFileSync(outPath, text)
  console.error(`WROTE ${outPath}`)
}
