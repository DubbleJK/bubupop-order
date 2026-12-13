import { SHOP_TOKEN_KEY, readStoredShopToken } from './shopToken'

export function readShopToken(): string {
  return readStoredShopToken()
}

/** 다음 REST 요청부터 매장 세션을 붙인다. 실시간 소켓은 이 값을 실을 수 없다. */
export function applyShopToken(token: string | null): void {
  try {
    if (token) {
      localStorage.setItem(SHOP_TOKEN_KEY, token)
      sessionStorage.setItem(SHOP_TOKEN_KEY, token)
    } else {
      localStorage.removeItem(SHOP_TOKEN_KEY)
      sessionStorage.removeItem(SHOP_TOKEN_KEY)
    }
  } catch {
    /* 세션 저장이 안 되면 이번 브라우저에서는 서버 세션 없이 동작한다 */
  }
}

export function clearShopToken(): void {
  applyShopToken(null)
}
