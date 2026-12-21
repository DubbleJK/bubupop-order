import { applyShopToken, clearShopToken, readShopToken } from './shopSession'
import { newPinAccepted, shopDeviceId } from './shopToken'
import { supabase } from './supabase'

const SESSION_KEY = 'bubupop-shop-until'
const LOCAL_HASH_KEY = 'bubupop-shop-pin'
const SESSION_MS = 10 * 60 * 60 * 1000

function readStored(key: string): string {
  try {
    const saved = localStorage.getItem(key) || ''
    if (saved) return saved
    const older = sessionStorage.getItem(key) || ''
    if (older) localStorage.setItem(key, older)
    return older
  } catch {
    return ''
  }
}

function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
    sessionStorage.setItem(key, value)
  } catch {
    /* 이 브라우저에 시간을 남기지 못하면 다시 들어올 때 비밀번호를 묻는다 */
  }
}

function removeStored(key: string): void {
  try {
    localStorage.removeItem(key)
    sessionStorage.removeItem(key)
  } catch {
    /* 만료 표시를 지우지 못해도 시간은 지난 것으로 본다 */
  }
}

let pinMessage = ''

export function shopPinMessage(): string {
  return pinMessage
}

export { newPinAccepted } from './shopToken'

function readSessionUntil(): number {
  const value = Number(readStored(SESSION_KEY))
  return Number.isFinite(value) ? value : 0
}

function rememberShopSession(until = Date.now() + SESSION_MS): void {
  writeStored(SESSION_KEY, String(until))
}

function dropLocalHash(): void {
  try {
    localStorage.removeItem(LOCAL_HASH_KEY)
  } catch {
    /* 이전 해시를 지우지 못해도 서버 확인은 그대로다 */
  }
}

/** 이 브라우저에 서버 세션이 있고 10시간이 남았는지 확인한다. */
export function isShopSessionOpen(now = Date.now()): boolean {
  if (!readShopToken()) return false
  const until = readSessionUntil()
  if (until > now) return true
  if (until) removeStored(SESSION_KEY)
  return false
}

/** 같은 접속 주소에 남은 로그인이 있으면 비밀번호 없이 잇는다. 남은 10시간을 늘리지는 않는다. */
export async function resumeShopByIp(): Promise<boolean> {
  if (isShopSessionOpen()) return true
  if (!supabase) return false
  const { data, error } = await supabase.rpc('resume_shop_by_ip')
  if (error || typeof data !== 'string' || !data.includes('|')) return false
  const [token, untilText] = data.split('|')
  const until = Number(untilText)
  if (!/^[0-9a-f]{64}$/.test(token) || !Number.isFinite(until) || until <= Date.now()) return false
  applyShopToken(token)
  rememberShopSession(until)
  return true
}

const KIOSK_HOLD_MS = 30 * 24 * 60 * 60 * 1000

/** 열려 있는 동안 서버 로그인 만료를 10시간 뒤로 다시 잡는다. 함수가 없으면 그대로 둔다. */
export async function touchShopSession(): Promise<void> {
  if (!supabase || !isShopSessionOpen()) return
  const { error } = await supabase.rpc('touch_shop_session')
  if (error) return
  const until = readSessionUntil()
  const floor = Date.now() + 8 * 60 * 60 * 1000
  if (until < floor) rememberShopSession()
}

/** 이 기기에 로그인이 남아 있어도 서버가 거절하면 거짓이다. 연결이 끊기면 화면을 닫지 않는다. */
export async function shopSessionLive(): Promise<boolean> {
  if (!isShopSessionOpen()) return false
  if (!supabase) return true
  const { data, error } = await supabase.rpc('shop_session_ok')
  if (error) return true
  return data === true
}

/** 키오스크만 호출한다. 함수가 없으면 매장 로그인 10시간을 그대로 둔다. */
export async function holdKioskSession(): Promise<void> {
  if (!supabase || !isShopSessionOpen()) return
  const { error } = await supabase.rpc('keep_kiosk_session')
  if (error) return
  rememberShopSession(Date.now() + KIOSK_HOLD_MS)
}

function failureMessage(error: { code?: string; message?: string } | null, fallback: string): string {
  const text = `${error?.code ?? ''} ${error?.message ?? ''}`
  if (text.includes('PGRST202') || text.includes('does not exist') || text.includes('schema cache')) {
    return '서버 인증이 아직 적용되지 않았습니다. 들어갈 수 없습니다.'
  }
  return error?.message || fallback
}

function authResult(
  data: unknown,
  error: { code?: string; message?: string } | null,
  fallback: string,
): { token: string; message: string } {
  if (typeof data === 'string' && /^[0-9a-f]{64}$/.test(data)) return { token: data, message: '' }
  if (typeof data === 'string' && data.startsWith('!')) return { token: '', message: data.slice(1) }
  return { token: '', message: failureMessage(error, fallback) }
}

export async function matchesShopPin(input: string): Promise<boolean> {
  const pin = input.trim()
  pinMessage = ''
  if (!pin) return false
  if (!supabase) {
    pinMessage = '서버에 연결되지 않아 들어갈 수 없습니다.'
    return false
  }
  const { data, error } = await supabase.rpc('verify_shop_pin', { p_pin: pin, p_device: shopDeviceId() })
  const result = authResult(data, error, '서버에 연결되지 않아 들어갈 수 없습니다.')
  if (!result.token) {
    pinMessage = result.message
    return false
  }
  applyShopToken(result.token)
  rememberShopSession()
  dropLocalHash()
  return true
}

export async function lockShopSession(): Promise<void> {
  if (readShopToken() && supabase) {
    try {
      await supabase.rpc('revoke_shop_session')
    } catch {
      /* 서버 세션을 지우지 못해도 이 기기의 토큰은 버린다 */
    }
  }
  clearShopToken()
  dropLocalHash()
  removeStored(SESSION_KEY)
}

export async function changeShopPin(current: string, next: string): Promise<'ok' | 'wrong' | 'short' | 'save'> {
  const currentPin = current.trim()
  const nextPin = next.trim()
  pinMessage = ''
  if (!newPinAccepted(nextPin)) return 'short'
  if (!supabase) {
    pinMessage = '서버에 연결되지 않아 비밀번호를 바꾸지 못했습니다.'
    return 'save'
  }
  const { data, error } = await supabase.rpc('change_shop_pin', {
    p_current: currentPin,
    p_next: nextPin,
    p_device: shopDeviceId(),
  })
  const result = authResult(data, error, '비밀번호를 서버에 저장하지 못했습니다.')
  if (!result.token) {
    pinMessage = result.message
    if (result.message.includes('맞지')) return 'wrong'
    if (result.message.includes('6자리')) return 'short'
    return 'save'
  }
  applyShopToken(result.token)
  rememberShopSession()
  dropLocalHash()
  return 'ok'
}
