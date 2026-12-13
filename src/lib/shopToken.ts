export const SHOP_TOKEN_KEY = 'bubupop-shop-token'
export const MIN_NEW_PIN_LENGTH = 6

export function newPinAccepted(pin: string): boolean {
  return pin.trim().length >= MIN_NEW_PIN_LENGTH
}
const DEVICE_KEY = 'bubupop-shop-device'

export function shopDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_KEY) || ''
    if (/^[a-f0-9]{32}$/.test(existing)) return existing
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    const id = Array.from(bytes).map(value => value.toString(16).padStart(2, '0')).join('')
    localStorage.setItem(DEVICE_KEY, id)
    return id
  } catch {
    return 'browser'
  }
}

export function readStoredShopToken(): string {
  try {
    const saved = localStorage.getItem(SHOP_TOKEN_KEY) || ''
    if (saved) return saved
    const older = sessionStorage.getItem(SHOP_TOKEN_KEY) || ''
    if (older) localStorage.setItem(SHOP_TOKEN_KEY, older)
    return older
  } catch {
    return ''
  }
}

export function shopFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers)
  const token = readStoredShopToken()
  if (token) headers.set('x-shop-session', token)
  return fetch(input, { ...init, headers })
}
