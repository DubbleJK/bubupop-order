import { supabase } from './supabase'

const STORAGE_KEY = 'bubupop-shop-pin'
const DEFAULT_PIN = '0000'
const HASH_RE = /^[a-f0-9]{64}$/
export const SHOP_PIN_ROW_ID = '__settings_shop_pin__'
const SETTINGS_DATE = '1970-01-01'

const SESSION_KEY = 'bubupop-shop-until'
const SESSION_MS = 8 * 60 * 60 * 1000

let sessionPin = ''

export function getShopSession(): string {
  return sessionPin
}

function readSessionUntil(): number {
  try {
    const value = Number(sessionStorage.getItem(SESSION_KEY))
    return Number.isFinite(value) ? value : 0
  } catch {
    return 0
  }
}

/** 이 탭에서 로그인한 뒤 8시간이 남았는지 확인한다. */
export function isShopSessionOpen(now = Date.now()): boolean {
  const until = readSessionUntil()
  if (until > now) return true
  if (until) {
    try {
      sessionStorage.removeItem(SESSION_KEY)
    } catch {
      /* 만료 표시를 지우지 못해도 시간은 지난 것으로 본다 */
    }
  }
  return false
}

function rememberShopSession(): void {
  try {
    sessionStorage.setItem(SESSION_KEY, String(Date.now() + SESSION_MS))
  } catch {
    /* 이 탭에 시간을 남기지 못하면 새로고침 때 다시 묻는다 */
  }
}

async function digest(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  const buf = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(buf))
    .map(value => value.toString(16).padStart(2, '0'))
    .join('')
}

function readLocal(): string {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || ''
    return HASH_RE.test(raw) ? raw : ''
  } catch {
    return ''
  }
}

function writeLocal(hash: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, hash)
  } catch {
    /* 이 기기 저장이 안 되어도 서버 비밀번호는 유지한다 */
  }
}

async function readHash(): Promise<string> {
  if (!supabase) return readLocal()
  const { data, error } = await supabase.from('orders').select('order_data').eq('id', SHOP_PIN_ROW_ID).maybeSingle()
  if (error) return readLocal()
  const raw = data?.order_data as { pinHash?: unknown } | undefined
  const hash = typeof raw?.pinHash === 'string' && HASH_RE.test(raw.pinHash) ? raw.pinHash : ''
  if (hash) writeLocal(hash)
  return hash
}

async function matchesHash(input: string, hash: string): Promise<boolean> {
  if (!hash) return input === DEFAULT_PIN
  return (await digest(input)) === hash
}

export async function matchesShopPin(input: string): Promise<boolean> {
  const pin = input.trim()
  if (!pin) return false
  const ok = await matchesHash(pin, await readHash())
  if (ok) {
    sessionPin = pin
    rememberShopSession()
  }
  return ok
}

export async function changeShopPin(current: string, next: string): Promise<'ok' | 'wrong' | 'save'> {
  const currentPin = current.trim()
  const nextPin = next.trim()
  if (!nextPin) return 'save'
  const hash = await readHash()
  if (!(await matchesHash(currentPin, hash))) return 'wrong'
  const nextHash = await digest(nextPin)
  if (supabase) {
    const { error } = await supabase.from('orders').upsert({
      id: SHOP_PIN_ROW_ID,
      date_key: SETTINGS_DATE,
      order_data: { pinHash: nextHash, updatedAt: new Date().toISOString() },
    })
    if (error) {
      console.warn('[shopPin] save error', error)
      return 'save'
    }
  }
  writeLocal(nextHash)
  sessionPin = nextPin
  return 'ok'
}
