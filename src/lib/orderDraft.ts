import type { OrderBlock, OrderType, TshirtItem } from '../types'

export const DRAFT_TTL_MS = 12 * 60 * 60 * 1000
const DRAFT_KEY = 'bubupop-order-draft-v1'
const MAX_CHARS = 1_500_000

export interface OrderDraft {
  savedAt: string
  screen: string
  ordererName: string
  orderChannel: string
  deliveryDate: string
  deliveryDateOther: string
  orderType: OrderType | null
  orderBlocks: OrderBlock[]
  popItems: OrderBlock['popItems']
  stickerItems: OrderBlock['stickerItems']
  dtfItems: OrderBlock['dtfItems']
  uvItems: OrderBlock['uvItems']
  cardBannerItems: OrderBlock['cardBannerItems']
  tshirtItem: TshirtItem
  expenseContent: string
  expenseAmount: string
  memo: string
  quoteAmountInput: string
  paidNow: boolean
  taxInvoice: boolean
  quick: boolean
  parcel: boolean
  visitPickup: boolean
  editingOrderId: string | null
  editingDateKey: string | null
  dueDateInput: string
  originalDueDate: string
  dueDateTouched: boolean
  amountTouched: boolean
  paidTouched: boolean
  editingPrependNextBlock: boolean
  imagesOmitted?: boolean
}

export function draftIsFresh(savedAt: string, now = Date.now()): boolean {
  const time = Date.parse(savedAt)
  return Number.isFinite(time) && now >= time && now - time < DRAFT_TTL_MS
}

export function draftHasContent(draft: Pick<OrderDraft, 'ordererName' | 'orderChannel' | 'memo' | 'orderBlocks' | 'popItems' | 'stickerItems' | 'dtfItems' | 'uvItems' | 'cardBannerItems' | 'expenseContent' | 'quoteAmountInput' | 'editingOrderId'>): boolean {
  return Boolean(
    draft.ordererName.trim()
    || draft.orderChannel.trim()
    || draft.memo.trim()
    || draft.expenseContent.trim()
    || draft.quoteAmountInput.trim()
    || draft.editingOrderId
    || (draft.orderBlocks?.length ?? 0) > 0
    || (draft.popItems?.length ?? 0) > 0
    || (draft.stickerItems?.length ?? 0) > 0
    || (draft.dtfItems?.length ?? 0) > 0
    || (draft.uvItems?.length ?? 0) > 0
    || (draft.cardBannerItems?.length ?? 0) > 0
  )
}

export function readOrderDraft(storage: Pick<Storage, 'getItem'> | null = browserStorage()): OrderDraft | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(DRAFT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as OrderDraft
    if (!parsed || typeof parsed.savedAt !== 'string' || !draftIsFresh(parsed.savedAt)) return null
    if (!draftHasContent(parsed)) return null
    return parsed
  } catch {
    return null
  }
}

export function writeOrderDraft(draft: OrderDraft, storage: Pick<Storage, 'setItem'> | null = browserStorage()): 'ok' | 'trimmed' | 'error' {
  if (!storage) return 'error'
  try {
    const full = JSON.stringify(draft)
    if (full.length <= MAX_CHARS) {
      storage.setItem(DRAFT_KEY, full)
      return 'ok'
    }
    const trimmed: OrderDraft = {
      ...draft,
      imagesOmitted: true,
      tshirtItem: { ...draft.tshirtItem, designImages: [] },
      orderBlocks: draft.orderBlocks.map(block => (
        block.tshirtItem ? { ...block, tshirtItem: { ...block.tshirtItem, designImages: [] } } : block
      )),
    }
    storage.setItem(DRAFT_KEY, JSON.stringify(trimmed))
    return 'trimmed'
  } catch {
    return 'error'
  }
}

export function clearOrderDraft(storage: Pick<Storage, 'removeItem'> | null = browserStorage()): void {
  if (!storage) return
  try {
    storage.removeItem(DRAFT_KEY)
  } catch {
    /* 저장소를 지우지 못해도 화면의 작성 내용은 따로 비운다 */
  }
}

function browserStorage(): Storage | null {
  try {
    return localStorage
  } catch {
    return null
  }
}
