import { applyShopToken, clearShopToken, readShopToken } from './shopSession'
import { newPinAccepted, shopDeviceId } from './shopToken'
import { supabase } from './supabase'

const SESSION_KEY = 'bubupop-shop-until'
const LOCAL_HASH_KEY = 'bubupop-shop-pin'
const SESSION_MS = 8 * 60 * 60 * 1000

let pinMessage = ''

export function shopPinMessage(): string {
  return pinMessage
}

export { newPinAccepted } from './shopToken'

function readSessionUntil(): number {
  try {
    const value = Number(sessionStorage.getItem(SESSION_KEY))
    return Number.isFinite(value) ? value : 0
  } catch {
    return 0
  }
}

function rememberShopSession(): void {
  try {
    sessionStorage.setItem(SESSION_KEY, String(Date.now() + SESSION_MS))
  } catch {
    /* 이 탭에 시간을 남기지 못하면 새로고침 때 다시 묻는다 */
  }
}

function dropLocalHash(): void {
  try {
    localStorage.removeItem(LOCAL_HASH_KEY)
  } catch {
    /* 이전 해시를 지우지 못해도 서버 확인은 그대로다 */
  }
}

/** 이 탭에 서버 세션이 있고 8시간이 남았는지 확인한다. */
export function isShopSessionOpen(now = Date.now()): boolean {
  if (!readShopToken()) return false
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
  try {
    sessionStorage.removeItem(SESSION_KEY)
  } catch {
    /* 탭 세션을 지우지 못해도 화면은 닫는다 */
  }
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
