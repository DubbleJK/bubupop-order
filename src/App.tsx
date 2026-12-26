import { useState, useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react'
import { supabase } from './lib/supabase'
import { getDateKey, fetchOpenOrders, fetchTodayCompleted, fetchOrderById, fetchOrdersForMonth, insertOrder, deleteOrder, updateOrder, saveOrderAmount, orderDateKey, mergeMonthOrders, pingOrders } from './lib/orderSync'
import { applyTshirtStockDelta } from './lib/tshirtStock'
import { TshirtSizeFields } from './TshirtSizeFields'
import { getLedgerSession, matchesSharedLedgerPassword } from './lib/ledgerPassword'
import { changeShopPin, isShopSessionOpen, lockShopSession, matchesShopPin, newPinAccepted, resumeShopByIp, shopPinMessage, touchShopSession } from './lib/shopPin'
import { applyShopToken, readShopToken } from './lib/shopSession'
import { clearOrderDraft, draftHasContent, readOrderDraft, writeOrderDraft, type OrderDraft } from './lib/orderDraft'
import { deleteJobId, dropCheckJobs, readCheckQueue, saveJobId, upsertCheckJob, writeCheckQueue, type CheckJob } from './lib/checkQueue'
import { ORDER_TYPE_LABELS, buildOrdersPrintHtml, compactBlock, dateFromKey, dateKeyFromDate, formatOrderText, orderIsExpense, resolveDelivery, scheduledDueDay, signedExpenseAmount, storedDueLabel } from './lib/orderFormat'
import { LedgerView, currentMonthKey, shiftMonth } from './LedgerView'
import { InventoryView, ShopNav } from './InventoryView'
import { OrderQueues, ProgressBoard, arrangeShipOrders } from './OrderQueues'
import { stockTabAlert, type CheckRequest, type StockTabAlert } from './lib/inventoryChecks'
import { applyOrderEvent, cancelPendingChecks, emptyInventory, loadInventory, loadStockAlert, saveRequest, subscribeInventory, type InventorySnapshot } from './lib/inventorySync'
import { ProofDialog } from './ProofDialog'
import { LIST_TONE_CHOICES, listTone, moveOrder, withBuiltinLists, type OrderListDef } from './lib/orderLanes'
import { loadOrderLists, saveOrderLists } from './lib/orderLists'
import { generateRecurringTasks } from './lib/recurringTasks'
import { RecurringTasksModal } from './RecurringTasksModal'
import { shrinkDataUrl, shrinkDesignFile } from './lib/shrinkImage'
import type { Screen, OrderType, PopItem, StickerItem, DtfItem, UvItem, CardBannerItem, TshirtItem, OrderListItem, OrderBlock } from './types'
import styles from './App.module.css'

const ORDER_CHANNEL_OPTIONS = ['개별 카톡방', '오픈채팅 카톡방', '부부피오피 플러스친구', '문자', '이메일', '기타']

const DELIVERY_DATE_OPTIONS = [
  { value: 'urgent', label: '당일/긴급', bold: true, red: true },
  { value: 'tomorrow', label: '내일' },
  { value: 'thisWeek', label: '이번주이내' },
  { value: 'nextWeek', label: '다음주까지' },
  { value: 'other', label: '기타(입력하기)', hasInput: true },
] as const

const POP_SIZES = [
  'A4 210*297',
  'A3 297*420',
  'A2 420*594',
  'A1 594*841',
  '8절 272*394',
  '4절 394*545',
  '2절 545*788',
]

const POP_CUSTOM_SIZE_VALUE = '직접 입력'
const POP_OTHER_PRODUCT_VALUE = '기타제품'

const STICKER_MATERIALS = ['모조지', '아트지', '유포지', '투명데드롱', 'pvc', '솔벤(코팅있음)', '솔벤(코팅없음)']

const TSHIRT_TYPES = ['면', '기능성', '그외']
const TSHIRT_COLORS = ['블랙', '화이트', '그외']

const initialTshirt: TshirtItem = {
  designImages: [],
  shirtType: '',
  shirtTypeOther: '',
  color: '',
  colorOther: '',
  sizeMemo: '',
}

function App() {
  const [screen, setScreen] = useState<Screen>(() => /^#stock(?:\/group\/[^/?#]+)?$/.test(window.location.hash) ? 'stock' : 'main')
  const screenRef = useRef(screen)
  screenRef.current = screen
  const [stockReturn, setStockReturn] = useState<Screen>('main')
  const [ordererName, setOrdererName] = useState('')
  const [orderChannel, setOrderChannel] = useState('')
  const [deliveryDate, setDeliveryDate] = useState('')
  const [deliveryDateOther, setDeliveryDateOther] = useState('')
  const [orderType, setOrderType] = useState<OrderType | null>(null)

  const [popItems, setPopItems] = useState<PopItem[]>([])
  const [stickerItems, setStickerItems] = useState<StickerItem[]>([])
  const [dtfItems, setDtfItems] = useState<DtfItem[]>([])
  const [uvItems, setUvItems] = useState<UvItem[]>([])
  const [expenseContent, setExpenseContent] = useState('')
  const [expenseAmount, setExpenseAmount] = useState('')
  const [cardBannerItems, setCardBannerItems] = useState<CardBannerItem[]>([])
  const [tshirtItem, setTshirtItem] = useState<TshirtItem>(initialTshirt)

  const [memo, setMemo] = useState('')
  const [orderList, setOrderList] = useState<OrderListItem[]>([])
  const orderListRef = useRef(orderList)
  orderListRef.current = orderList
  const [proofItem, setProofItem] = useState<OrderListItem | null>(null)
  const [listAddMessage, setListAddMessage] = useState('')
  const [formError, setFormError] = useState('')
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null)
  const [quoteAmountInput, setQuoteAmountInput] = useState('')
  const [paidNow, setPaidNow] = useState(false)
  const [ledgerMonth, setLedgerMonth] = useState(currentMonthKey)
  const [ledgerOrders, setLedgerOrders] = useState<OrderListItem[]>([])
  const [ledgerLoading, setLedgerLoading] = useState(false)
  const [ledgerNotice, setLedgerNotice] = useState('')
  const [askLedgerPw, setAskLedgerPw] = useState(false)
  const [ledgerPwInput, setLedgerPwInput] = useState('')
  const [ledgerPwError, setLedgerPwError] = useState('')
  const [ledgerPwChecking, setLedgerPwChecking] = useState(false)
  const [syncState, setSyncState] = useState<'off' | 'checking' | 'on' | 'error'>(supabase ? 'checking' : 'off')
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([])
  const [printNotice, setPrintNotice] = useState('')
  const [orderBlocks, setOrderBlocks] = useState<OrderBlock[]>([])
  const [editingPrependNextBlock, setEditingPrependNextBlock] = useState(false)
  const [editingOrderId, setEditingOrderId] = useState<string | null>(null)
  const [editingDateKey, setEditingDateKey] = useState<string | null>(null)
  const [dueDateInput, setDueDateInput] = useState('')
  const [originalDueDate, setOriginalDueDate] = useState('')
  const [dueDateTouched, setDueDateTouched] = useState(false)
  const [amountTouched, setAmountTouched] = useState(false)
  const [paidTouched, setPaidTouched] = useState(false)
  const [savingOrder, setSavingOrder] = useState(false)
  const [saveNotice, setSaveNotice] = useState('')
  const [stockWarning, setStockWarning] = useState('')
  const [imageNotice, setImageNotice] = useState('')
  const [shopOpen, setShopOpen] = useState(() => isShopSessionOpen())
  const [pinCurrent, setPinCurrent] = useState('')
  const [pinNext, setPinNext] = useState('')
  const [pinAgain, setPinAgain] = useState('')
  const [pinError, setPinError] = useState('')
  const [pinNotice, setPinNotice] = useState('')
  const [pinSaving, setPinSaving] = useState(false)
  const [gatePassword, setGatePassword] = useState('')
  const [gateError, setGateError] = useState('')
  const [gateChecking, setGateChecking] = useState(false)
  const [orderLists, setOrderLists] = useState<OrderListDef[]>([])
  const [taxInvoice, setTaxInvoice] = useState(false)
  const [quick, setQuick] = useState(false)
  const [parcel, setParcel] = useState(false)
  const [visitPickup, setVisitPickup] = useState(false)
  const [pinOpen, setPinOpen] = useState(false)
  const [listEditOpen, setListEditOpen] = useState(false)
  const [newListName, setNewListName] = useState('')
  const [colorListId, setColorListId] = useState<string | null>(null)
  const [listEditError, setListEditError] = useState('')
  const [inventory, setInventory] = useState<InventorySnapshot>(emptyInventory())
  const [stockGroupId, setStockGroupId] = useState('')
  const [stockItemId, setStockItemId] = useState<string | null>(null)
  const [stockNotice, setStockNotice] = useState('')
  const [stockSyncedAt, setStockSyncedAt] = useState('')
  const [stockLink, setStockLink] = useState<'ok' | 'error' | 'auth' | 'missing' | ''>('')
  const [tabAlert, setTabAlert] = useState<StockTabAlert>({ tone: 'default', count: 0 })
  const [pinFailures, setPinFailures] = useState<number | null>(null)
  const [draftOffer, setDraftOffer] = useState<OrderDraft | null>(null)
  const [checkJobs, setCheckJobs] = useState<CheckJob[]>(() => readCheckQueue())
  const checkJobsRef = useRef(checkJobs)
  checkJobsRef.current = checkJobs
  const [boardOpen, setBoardOpen] = useState(false)
  const [recurOpen, setRecurOpen] = useState(false)
  const [boardRefreshing, setBoardRefreshing] = useState(false)
  const [boardMoveError, setBoardMoveError] = useState('')
  const [doneToday, setDoneToday] = useState<OrderListItem[]>([])

  /** 완료하지 않은 발주서를 인쇄 목록으로 불러오고, 서버가 응답하는지도 확인 */
  useEffect(() => {
    if (!shopOpen) return
    let cancel = false
    loadOrderLists().then(lists => {
      if (!cancel) setOrderLists(withBuiltinLists(lists))
    })
    if (!supabase) return () => {
      cancel = true
    }
    void generateRecurringTasks().then(() => fetchOpenOrders()).then(({ orders, error }) => {
      if (cancel) return
      setSyncState(error ? 'error' : 'on')
      if (!error) setOrderList(orders)
    })
    fetchTodayCompleted().then(({ orders, error }) => {
      if (!cancel && !error) setDoneToday(orders)
    })
    const refreshInventory = () => {
      void loadInventory().then(snap => {
        if (cancel) return
        if (snap.authExpired) {
          setStockLink('auth')
          setShopOpen(false)
          window.dispatchEvent(new Event('bubupop-shop-close'))
          return
        }
        setStockSyncedAt(new Date().toISOString())
        setStockLink(snap.missing ? 'missing' : snap.error ? 'error' : 'ok')
        if (!snap.error) setTabAlert(stockTabAlert(snap.items))
        setInventory(prev => (snap.error && (prev.items.length > 0 || prev.requests.length > 0) ? prev : snap))
      })
    }
    refreshInventory()
    const unsubscribeInventory = subscribeInventory(refreshInventory)
    const onFocus = () => {
      if (document.visibilityState === 'hidden') return
      pingOrders().then(ok => {
        if (!cancel) setSyncState(ok ? 'on' : 'error')
      })
      refreshInventory()
    }
    window.addEventListener('focus', onFocus)
    return () => {
      cancel = true
      unsubscribeInventory()
      window.removeEventListener('focus', onFocus)
    }
  }, [shopOpen])

  useEffect(() => {
    if (shopOpen) return
    let cancel = false
    void resumeShopByIp().then(ok => {
      if (cancel || !ok) return
      setShopOpen(true)
      window.dispatchEvent(new Event('bubupop-shop-open'))
    })
    return () => {
      cancel = true
    }
  }, [shopOpen])

  useEffect(() => {
    if (!shopOpen) return
    const lockIfExpired = () => {
      if (isShopSessionOpen()) return
      setShopOpen(false)
      window.dispatchEvent(new Event('bubupop-shop-close'))
    }
    const timer = window.setInterval(lockIfExpired, 60_000)
    window.addEventListener('focus', lockIfExpired)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', lockIfExpired)
    }
  }, [shopOpen])

  const boardBusy = useRef(false)
  const reloadBoard = useCallback(async (silent = false) => {
    if (silent && boardBusy.current) return
    if (!silent) {
      setBoardRefreshing(true)
      setBoardMoveError('')
    }
    try {
      await generateRecurringTasks()
      const [lists, result] = await Promise.all([loadOrderLists(), fetchOpenOrders()])
      if (silent && boardBusy.current) return
      setOrderLists(withBuiltinLists(lists))
      if (result.error) {
        setSyncState('error')
        if (!silent) setBoardMoveError('다시 불러오지 못했습니다.')
        return
      }
      setSyncState('on')
      setOrderList(result.orders)
    } catch {
      if (!silent) setBoardMoveError('다시 불러오지 못했습니다.')
    } finally {
      if (!silent) setBoardRefreshing(false)
    }
  }, [])

  useEffect(() => {
    if (!boardOpen) return
    const timer = window.setInterval(() => {
      if (document.querySelector('[data-board-dragging]')) return
      void reloadBoard(true)
    }, 8000)
    const onVisible = () => {
      if (document.visibilityState === 'visible') void reloadBoard(true)
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [boardOpen, reloadBoard])

  const moveBoardGroup = useCallback((id: string, lane: string, index: number) => {
    const prev = orderListRef.current
    const next = moveOrder(prev, id, lane, index, orderLists)
    if (!next) return
    setBoardMoveError('')
    setOrderList(next)
    boardBusy.current = true
    const changed = next.filter(item => {
      const before = prev.find(order => order.id === item.id)
      return !!before && (before.listLane !== item.listLane || before.listRank !== item.listRank)
    })
    void Promise.all(changed.map(item => updateOrder(item, { includeMoney: false }))).then(results => {
      boardBusy.current = false
      if (results.some(ok => !ok)) {
        setOrderList(prev)
        setBoardMoveError('목록 이동을 저장하지 못했습니다.')
        setSyncState('error')
      }
    })
  }, [orderLists])

  const moveBoardDate = useCallback((id: string, columnId: string, index: number) => {
    const prev = orderListRef.current
    const today = dateKeyFromDate(new Date())
    const tomorrowDate = new Date()
    tomorrowDate.setDate(tomorrowDate.getDate() + 1)
    const tomorrow = dateKeyFromDate(tomorrowDate)
    const next = arrangeShipOrders(prev, id, columnId, index, today, tomorrow)
    if (!next) return
    setBoardMoveError('')
    setOrderList(next)
    boardBusy.current = true
    const moved = next.find(order => order.id === id)
    if (editingOrderId === id && moved?.dueDate) {
      setDueDateInput(moved.dueDate)
      setOriginalDueDate(moved.dueDate)
      setDueDateTouched(true)
    }
    const changed = next.filter(item => {
      const before = prev.find(order => order.id === item.id)
      return !!before && (before.shipRank !== item.shipRank || before.dueDate !== item.dueDate)
    })
    void Promise.all(changed.map(item => updateOrder(item, { includeMoney: false }))).then(results => {
      boardBusy.current = false
      if (results.some(ok => !ok)) {
        setOrderList(prev)
        setBoardMoveError('순서를 저장하지 못했습니다.')
        setSyncState('error')
      }
    })
  }, [editingOrderId])

  const goToOrderDetail = useCallback((type: OrderType) => {
    setOrderType(type)
    if (type === 'uv') {
      setUvItems(prev => (prev.length ? prev : [{ size: '', quantity: 0 }]))
    }
    setScreen(type === 'businesscard' || type === 'banner' ? 'cardbanner' : type)
  }, [])

  const goMain = useCallback(() => {
    setScreen('main')
  }, [])

  const sessionBoot = useRef(false)
  if (!sessionBoot.current) {
    sessionBoot.current = true
    if (isShopSessionOpen()) applyShopToken(readShopToken() || null)
  }

  const refreshInventory = useCallback(() => {
    void loadInventory().then(snap => {
      if (snap.authExpired) {
        setStockLink('auth')
        setShopOpen(false)
        window.dispatchEvent(new Event('bubupop-shop-close'))
        return
      }
      setStockSyncedAt(new Date().toISOString())
      setStockLink(snap.missing ? 'missing' : snap.error ? 'error' : 'ok')
      if (!snap.error) setTabAlert(stockTabAlert(snap.items))
      setInventory(prev => (snap.error && (prev.items.length > 0 || prev.requests.length > 0) ? prev : snap))
    })
  }, [])

  const refreshStockAlert = useCallback(() => {
    void loadStockAlert().then(alert => {
      if (alert.authExpired) {
        setStockLink('auth')
        setShopOpen(false)
        window.dispatchEvent(new Event('bubupop-shop-close'))
        return
      }
      setStockSyncedAt(new Date().toISOString())
      setStockLink(alert.missing ? 'missing' : alert.error ? 'error' : 'ok')
      if (alert.missing || alert.error) return
      setTabAlert(alert.urgent > 0
        ? { tone: 'urgent', count: alert.urgent }
        : alert.reserved > 0
          ? { tone: 'reserved', count: alert.reserved }
          : { tone: 'default', count: 0 })
    })
  }, [])

  const rememberCheckFailure = useCallback((job: CheckJob) => {
    setCheckJobs(prev => {
      const next = upsertCheckJob(prev, job)
      writeCheckQueue(next)
      return next
    })
  }, [])

  const retryChecks = useCallback(async () => {
    if (!isShopSessionOpen()) return
    let next = checkJobsRef.current
    if (next.length === 0) return
    for (const job of [...next]) {
      if (job.kind === 'delete') {
        const result = await cancelPendingChecks(job.orderId)
        if (result === 'ok') next = dropCheckJobs(next, job.orderId)
        continue
      }
      const loaded = await fetchOrderById(job.orderId)
      if (loaded.error) continue
      if (!loaded.order) {
        next = dropCheckJobs(next, job.orderId)
        continue
      }
      const saved = await applyOrderEvent(loaded.order, 'save')
      if (saved !== 'ok') continue
      if (job.alsoComplete) {
        const finished = await applyOrderEvent(loaded.order, 'complete')
        if (finished !== 'ok') continue
      }
      next = dropCheckJobs(next, job.orderId)
    }
    writeCheckQueue(next)
    setCheckJobs(next)
    if (next.length === 0) setStockNotice('')
    else setStockNotice('아직 전달되지 않은 재고 확인 요청이 있습니다. 발주서는 그대로입니다.')
    refreshInventory()
  }, [refreshInventory])

  const syncSavedOrder = useCallback((item: OrderListItem) => {
    void applyOrderEvent(item, 'save').then(async saved => {
      if (saved !== 'ok') {
        rememberCheckFailure({
          id: saveJobId(item.id),
          kind: 'save',
          orderId: item.id,
          alsoComplete: Boolean(item.completed),
          failedAt: new Date().toISOString(),
          message: saved,
          attempts: 1,
        })
        setStockNotice(saved === 'missing'
          ? '재고 표가 아직 없어 확인 요청을 보류했습니다. 발주서는 저장되었습니다.'
          : '재고 확인 요청을 보내지 못했습니다. 발주서는 저장되었습니다.')
        return
      }
      if (item.completed) {
        const finished = await applyOrderEvent(item, 'complete')
        if (finished !== 'ok') {
          rememberCheckFailure({
            id: saveJobId(item.id),
            kind: 'save',
            orderId: item.id,
            alsoComplete: true,
            failedAt: new Date().toISOString(),
            message: finished,
            attempts: 1,
          })
          setStockNotice('작업 완료 확인 요청을 보내지 못했습니다. 완료 처리는 반영되었습니다.')
          return
        }
      }
      setCheckJobs(prev => {
        const next = dropCheckJobs(prev, item.id)
        writeCheckQueue(next)
        return next
      })
      setStockNotice('')
      refreshInventory()
    })
  }, [refreshInventory, rememberCheckFailure])

  const syncCompletedOrder = useCallback((item: OrderListItem) => {
    void applyOrderEvent(item, 'complete').then(result => {
      if (result !== 'ok') {
        rememberCheckFailure({
          id: saveJobId(item.id),
          kind: 'save',
          orderId: item.id,
          alsoComplete: true,
          failedAt: new Date().toISOString(),
          message: result,
          attempts: 1,
        })
        setStockNotice('재고 확인 요청을 보내지 못했습니다. 완료 처리는 반영되었습니다.')
        return
      }
      setCheckJobs(prev => {
        const next = dropCheckJobs(prev, item.id)
        writeCheckQueue(next)
        return next
      })
      refreshInventory()
    })
  }, [refreshInventory, rememberCheckFailure])

  const syncDeletedOrder = useCallback((id: string) => {
    void cancelPendingChecks(id).then(result => {
      if (result !== 'ok') {
        rememberCheckFailure({
          id: deleteJobId(id),
          kind: 'delete',
          orderId: id,
          failedAt: new Date().toISOString(),
          message: result,
          attempts: 1,
        })
        setStockNotice('재고 확인 요청을 취소하지 못했습니다. 발주서는 지워졌습니다.')
        return
      }
      setCheckJobs(prev => {
        const next = dropCheckJobs(prev, id)
        writeCheckQueue(next)
        return next
      })
      refreshInventory()
    })
  }, [refreshInventory, rememberCheckFailure])

  const rememberStockReturn = useCallback(() => {
    const from = screenRef.current
    setStockReturn(from === 'stock' ? 'main' : from)
  }, [])

  const openStock = useCallback((groupId: string, itemId: string | null) => {
    rememberStockReturn()
    setStockGroupId(groupId)
    setStockItemId(itemId)
    setScreen('stock')
  }, [rememberStockReturn])

  const openStockScreen = useCallback(() => {
    rememberStockReturn()
    setStockGroupId('')
    setStockItemId(null)
    setScreen('stock')
  }, [rememberStockReturn])

  const leaveStock = useCallback(() => {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`)
    setScreen(stockReturn === 'stock' ? 'main' : stockReturn)
  }, [stockReturn])

  const saveCheck = useCallback((row: CheckRequest) => {
    void saveRequest(row).then(result => {
      if (result === 'error') setStockNotice('확인 상태를 저장하지 못했습니다.')
      else refreshInventory()
    })
  }, [refreshInventory])

  const pushCurrentToOrderBlocks = useCallback(() => {
    if (!orderType) return
    const raw: OrderBlock = { orderType }
    if (orderType === 'pop') raw.popItems = [...popItems]
    if (orderType === 'sticker') raw.stickerItems = [...stickerItems]
    if (orderType === 'dtf') raw.dtfItems = [...dtfItems]
    if (orderType === 'uv') raw.uvItems = [...uvItems]
    if (orderType === 'expense') {
      raw.expenseItem = { content: expenseContent.trim(), amount: Number(expenseAmount) || 0 }
    }
    if (orderType === 'businesscard' || orderType === 'banner') raw.cardBannerItems = [...cardBannerItems]
    if (orderType === 'tshirt') raw.tshirtItem = { ...tshirtItem, designImages: [...tshirtItem.designImages] }
    const block = compactBlock(raw)
    if (!block) return
    if (editingPrependNextBlock) {
      setOrderBlocks(prev => [block, ...prev])
      setEditingPrependNextBlock(false)
    } else {
      setOrderBlocks(prev => [...prev, block])
    }
  }, [orderType, popItems, stickerItems, dtfItems, uvItems, expenseContent, expenseAmount, cardBannerItems, tshirtItem, editingPrependNextBlock])

  const clearCurrentProductAndGoMain = useCallback(() => {
    pushCurrentToOrderBlocks()
    setPopItems([])
    setStickerItems([])
    setDtfItems([])
    setUvItems([])
    setExpenseContent('')
    setExpenseAmount('')
    setCardBannerItems([])
    setTshirtItem(initialTshirt)
    goMain()
  }, [pushCurrentToOrderBlocks, goMain])

  const goSummary = useCallback(() => {
    pushCurrentToOrderBlocks()
    setScreen('summary')
  }, [pushCurrentToOrderBlocks])

  const addPopItem = useCallback(() => {
    setPopItems(prev => [...prev, { size: '', quantity: 0 }])
  }, [])
  const updatePopItem = useCallback((i: number, field: keyof PopItem, value: string | number) => {
    setPopItems(prev => prev.map((item, idx) => (idx === i ? { ...item, [field]: value } : item)))
  }, [])
  const removePopItem = useCallback((index: number) => {
    setPopItems(prev => prev.filter((_, i) => i !== index))
  }, [])

  const addStickerItem = useCallback(() => {
    setStickerItems(prev => [...prev, { material: '', width: '', height: '', quantity: 0 }])
  }, [])
  const updateStickerItem = useCallback((i: number, field: keyof StickerItem, value: string | number) => {
    setStickerItems(prev => prev.map((item, idx) => (idx === i ? { ...item, [field]: value } : item)))
  }, [])
  const removeStickerItem = useCallback((index: number) => {
    setStickerItems(prev => prev.filter((_, i) => i !== index))
  }, [])

  const addDtfItem = useCallback(() => {
    setDtfItems(prev => [...prev, { size: '', quantity: 0 }])
  }, [])
  const updateDtfItem = useCallback((i: number, field: keyof DtfItem, value: string | number) => {
    setDtfItems(prev => prev.map((item, idx) => (idx === i ? { ...item, [field]: value } : item)))
  }, [])
  const removeDtfItem = useCallback((index: number) => {
    setDtfItems(prev => prev.filter((_, i) => i !== index))
  }, [])

  const addUvItem = useCallback(() => {
    setUvItems(prev => [...prev, { size: '', quantity: 0 }])
  }, [])
  const updateUvItem = useCallback((i: number, field: keyof UvItem, value: string | number) => {
    setUvItems(prev => prev.map((item, idx) => (idx === i ? { ...item, [field]: value } : item)))
  }, [])
  const removeUvItem = useCallback((index: number) => {
    setUvItems(prev => prev.filter((_, i) => i !== index))
  }, [])

  const addCardBannerItem = useCallback(() => {
    setCardBannerItems(prev => [...prev, { size: '', quantity: 0 }])
  }, [])
  const updateCardBannerItem = useCallback((i: number, field: keyof CardBannerItem, value: string | number) => {
    setCardBannerItems(prev => prev.map((item, idx) => (idx === i ? { ...item, [field]: value } : item)))
  }, [])
  const removeCardBannerItem = useCallback((index: number) => {
    setCardBannerItems(prev => prev.filter((_, i) => i !== index))
  }, [])

  const handleTshirtDesignUpload = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files
    if (!files?.length) return
    setImageNotice('')
    Array.from(files).forEach(file => {
      void shrinkDesignFile(file)
        .then(src => setTshirtItem(prev => ({ ...prev, designImages: [...prev.designImages, src] })))
        .catch(() => setImageNotice('시안 이미지를 읽지 못했습니다.'))
    })
    e.target.value = ''
  }, [])

  const clearDraft = useCallback(() => {
    setOrderBlocks([])
    setOrdererName('')
    setOrderChannel('')
    setDeliveryDate('')
    setDeliveryDateOther('')
    setOrderType(null)
    setPopItems([])
    setStickerItems([])
    setDtfItems([])
    setUvItems([])
    setExpenseContent('')
    setExpenseAmount('')
    setCardBannerItems([])
    setTshirtItem(initialTshirt)
    setMemo('')
    setQuoteAmountInput('')
    setPaidNow(false)
    setEditingOrderId(null)
    setEditingDateKey(null)
    setDueDateInput('')
    setOriginalDueDate('')
    setDueDateTouched(false)
    setAmountTouched(false)
    setPaidTouched(false)
    setTaxInvoice(false)
    setQuick(false)
    setParcel(false)
    setVisitPickup(false)
    setEditingPrependNextBlock(false)
    setFormError('')
    clearOrderDraft()
    setDraftOffer(null)
  }, [])

  const acceptDraft = useCallback(() => {
    const draft = draftOffer
    if (!draft) return
    setOrdererName(draft.ordererName || '')
    setOrderChannel(draft.orderChannel || '')
    setDeliveryDate(draft.deliveryDate || '')
    setDeliveryDateOther(draft.deliveryDateOther || '')
    setOrderType(draft.orderType ?? null)
    setOrderBlocks(draft.orderBlocks || [])
    setPopItems(draft.popItems || [])
    setStickerItems(draft.stickerItems || [])
    setDtfItems(draft.dtfItems || [])
    setUvItems(draft.uvItems || [])
    setCardBannerItems(draft.cardBannerItems || [])
    setTshirtItem(draft.tshirtItem || initialTshirt)
    setExpenseContent(draft.expenseContent || '')
    setExpenseAmount(draft.expenseAmount || '')
    setMemo(draft.memo || '')
    setQuoteAmountInput(draft.quoteAmountInput || '')
    setPaidNow(Boolean(draft.paidNow))
    setTaxInvoice(Boolean(draft.taxInvoice))
    setQuick(Boolean(draft.quick))
    setParcel(Boolean(draft.parcel))
    setVisitPickup(Boolean(draft.visitPickup))
    setEditingOrderId(draft.editingOrderId)
    setEditingDateKey(draft.editingDateKey)
    setDueDateInput(draft.dueDateInput || '')
    setOriginalDueDate(draft.originalDueDate || '')
    setDueDateTouched(Boolean(draft.dueDateTouched))
    setAmountTouched(Boolean(draft.amountTouched))
    setPaidTouched(Boolean(draft.paidTouched))
    setEditingPrependNextBlock(Boolean(draft.editingPrependNextBlock))
    const screens: Screen[] = ['main', 'pop', 'sticker', 'dtf', 'uv', 'expense', 'cardbanner', 'tshirt', 'summary', 'ledger', 'stock']
    setScreen(screens.includes(draft.screen as Screen) ? draft.screen as Screen : 'main')
    if (draft.imagesOmitted) setImageNotice('시안 이미지가 커서 임시 저장에서 빠졌습니다. 시안은 다시 올려 주세요.')
    setDraftOffer(null)
  }, [draftOffer])

  useEffect(() => {
    if (!shopOpen) return
    setDraftOffer(readOrderDraft())
  }, [shopOpen])

  useEffect(() => {
    const lock = () => {
      void lockShopSession()
      clearOrderDraft()
      setDraftOffer(null)
      setCheckJobs([])
      clearDraft()
    }
    window.addEventListener('bubupop-shop-close', lock)
    return () => window.removeEventListener('bubupop-shop-close', lock)
  }, [clearDraft])

  useEffect(() => {
    if (!shopOpen || draftOffer) return
    const timer = window.setTimeout(() => {
      const draft: OrderDraft = {
        savedAt: new Date().toISOString(),
        screen,
        ordererName,
        orderChannel,
        deliveryDate,
        deliveryDateOther,
        orderType,
        orderBlocks,
        popItems,
        stickerItems,
        dtfItems,
        uvItems,
        cardBannerItems,
        tshirtItem,
        expenseContent,
        expenseAmount,
        memo,
        quoteAmountInput,
        paidNow,
        taxInvoice,
        quick,
        parcel,
        visitPickup,
        editingOrderId,
        editingDateKey,
        dueDateInput,
        originalDueDate,
        dueDateTouched,
        amountTouched,
        paidTouched,
        editingPrependNextBlock,
      }
      if (!draftHasContent(draft)) return
      if (writeOrderDraft(draft) === 'trimmed') setImageNotice('시안 이미지가 커서 임시 저장에서 빠졌습니다.')
    }, 500)
    return () => window.clearTimeout(timer)
  }, [
    shopOpen, draftOffer, screen, ordererName, orderChannel, deliveryDate, deliveryDateOther, orderType,
    orderBlocks, popItems, stickerItems, dtfItems, uvItems, cardBannerItems, tshirtItem, expenseContent,
    expenseAmount, memo, quoteAmountInput, paidNow, taxInvoice, quick, parcel, visitPickup, editingOrderId,
    editingDateKey, dueDateInput, originalDueDate, dueDateTouched, amountTouched, paidTouched, editingPrependNextBlock,
  ])

  useEffect(() => {
    if (!shopOpen) return
    void touchShopSession()
    const timer = window.setInterval(() => {
      void touchShopSession()
    }, 20 * 60 * 1000)
    return () => window.clearInterval(timer)
  }, [shopOpen])

  useEffect(() => {
    if (!shopOpen) return
    const jobs = readCheckQueue()
    checkJobsRef.current = jobs
    setCheckJobs(jobs)
    void retryChecks()
  }, [shopOpen, retryChecks])

  useEffect(() => {
    if (!shopOpen) return
    let timer = 0
    const hidden = () => document.visibilityState === 'hidden'
    const run = () => {
      if (hidden()) return
      if (screenRef.current === 'stock') void refreshInventory()
      else void refreshStockAlert()
    }
    const arm = () => {
      window.clearInterval(timer)
      if (hidden()) return
      timer = window.setInterval(run, screenRef.current === 'stock' ? 8000 : 30000)
    }
    arm()
    const onVisible = () => {
      if (hidden()) {
        window.clearInterval(timer)
        return
      }
      run()
      arm()
    }
    const onOnline = () => {
      run()
      void retryChecks()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onOnline)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onOnline)
    }
  }, [shopOpen, screen, refreshInventory, refreshStockAlert, retryChecks])

  useEffect(() => {
    if (!pinOpen || !supabase) return
    let cancel = false
    void supabase.rpc('shop_auth_report').then(({ data, error }) => {
      if (cancel || error || !data || typeof data !== 'object') return
      const count = Number((data as { failures15m?: unknown }).failures15m)
      if (Number.isFinite(count)) setPinFailures(count)
    })
    return () => {
      cancel = true
    }
  }, [pinOpen])

  const cancelEdit = useCallback(() => {
    clearDraft()
    setScreen('main')
  }, [clearDraft])

  const saveExpense = useCallback(async () => {
    if (savingOrder) return
    const content = expenseContent.trim()
    const amount = Number(expenseAmount)
    if (!content) {
      setFormError('지출 내용을 입력해 주세요.')
      return
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      setFormError('지출 금액을 입력해 주세요.')
      return
    }
    setFormError('')
    setSavingOrder(true)
    const block: OrderBlock = { orderType: 'expense', expenseItem: { content, amount } }
    const dateKey = editingDateKey || getDateKey()
    const newItem: OrderListItem = {
      id: editingOrderId || Date.now().toString(),
      ordererName: content,
      orderChannel: '',
      deliveryLabel: '',
      deliveryDate: '',
      deliveryDateOther: '',
      orderProduct: ORDER_TYPE_LABELS.expense,
      fullText: formatOrderText({
        ordererName: content,
        orderChannel: '',
        deliveryDate: '',
        deliveryDateOther: '',
        memo: '',
        orderBlocks: [block],
      }),
      orderType: 'expense',
      designImages: [],
      memo: '',
      quoteAmount: signedExpenseAmount(amount),
      paid: true,
      completed: true,
      dateKey,
      orderBlocks: [block],
    }
    const ok = editingOrderId ? await updateOrder(newItem) : await insertOrder(dateKey, newItem)
    setSavingOrder(false)
    if (!ok) {
      setFormError('서버에 저장하지 못했습니다. 다시 눌러 주세요.')
      setSyncState('error')
      return
    }
    setOrderList(prev => prev.filter(order => order.id !== newItem.id))
    syncSavedOrder(newItem)
    setListAddMessage('지출이 가계부에 마이너스로 기록되었습니다.')
    setTimeout(() => setListAddMessage(''), 2500)
    clearDraft()
    setScreen('main')
  }, [savingOrder, expenseContent, expenseAmount, editingDateKey, editingOrderId, clearDraft, syncSavedOrder])

  const generateOrder = useCallback(async () => {
    if (savingOrder) return
    const writtenAt = editingDateKey ? (dateFromKey(editingDateKey) ?? new Date()) : new Date()
    const keptDue = editingOrderId ? (dueDateTouched ? dueDateInput.trim() : originalDueDate) : ''
    const pickedDue = keptDue ? dateFromKey(keptDue) : null
    const blocks = orderBlocks.map(compactBlock).filter((b): b is OrderBlock => b !== null)
    if (blocks.length === 0) {
      setFormError('품목을 한 줄 이상 입력한 뒤 발주서를 생성해 주세요.')
      return
    }
    setFormError('')
    setSavingOrder(true)
    const prepared = await Promise.all(
      blocks.map(async block => {
        if (block.orderType !== 'tshirt' || !block.tshirtItem) return block
        const designImages = await Promise.all(block.tshirtItem.designImages.map(src => shrinkDataUrl(src)))
        return { ...block, tshirtItem: { ...block.tshirtItem, designImages } }
      })
    )
    const delivery = pickedDue
      ? { display: storedDueLabel(pickedDue) }
      : resolveDelivery(deliveryDate, deliveryDateOther, writtenAt)
    const fullText = formatOrderText({
      ordererName,
      orderChannel,
      deliveryDate,
      deliveryDateOther,
      memo,
      orderBlocks: prepared,
      writtenAt,
      dueDate: pickedDue ? dateKeyFromDate(pickedDue) : undefined,
    })
    const productLabels = prepared.map(b => ORDER_TYPE_LABELS[b.orderType]).join(', ')
    const allDesignImages = prepared
      .filter(b => b.orderType === 'tshirt')
      .flatMap(b => b.tshirtItem?.designImages ?? [])
    const dateKey = editingDateKey || getDateKey()
    let previous = editingOrderId ? orderListRef.current.find(order => order.id === editingOrderId) : undefined
    if (editingOrderId && !previous) {
      const loaded = await fetchOrderById(editingOrderId)
      previous = loaded.order ?? undefined
    }
    const newItem: OrderListItem = {
      id: editingOrderId || Date.now().toString(),
      ordererName,
      orderChannel,
      deliveryLabel: delivery.display,
      deliveryDate,
      deliveryDateOther: deliveryDateOther || '',
      orderProduct: productLabels,
      fullText,
      orderType: prepared[0].orderType,
      designImages: allDesignImages,
      memo,
      quoteAmount: quoteAmountInput ? Number(quoteAmountInput) : null,
      paid: paidNow,
      dateKey,
      dueDate: pickedDue ? dateKeyFromDate(pickedDue) : undefined,
      listLane: previous?.listLane,
      listRank: previous?.listRank,
      taxInvoice: taxInvoice || undefined,
      quick: quick || undefined,
      parcel: parcel || undefined,
      visitPickup: visitPickup || undefined,
      orderBlocks: prepared.map(b => ({
        ...b,
        popItems: b.popItems ? [...b.popItems] : undefined,
        stickerItems: b.stickerItems ? [...b.stickerItems] : undefined,
        dtfItems: b.dtfItems ? [...b.dtfItems] : undefined,
        uvItems: b.uvItems ? [...b.uvItems] : undefined,
        expenseItem: b.expenseItem ? { ...b.expenseItem } : undefined,
        cardBannerItems: b.cardBannerItems ? [...b.cardBannerItems] : undefined,
        tshirtItem: b.tshirtItem
          ? {
              ...b.tshirtItem,
              designImages: [...b.tshirtItem.designImages],
            }
          : undefined,
      })),
    }
    if (editingOrderId && !amountTouched) delete newItem.quoteAmount
    if (editingOrderId && !paidTouched) delete newItem.paid
    let moneySaved = false
    if (editingOrderId && (amountTouched || paidTouched)) {
      const write: { quoteAmount?: number | null; paid?: boolean } = {}
      if (amountTouched) write.quoteAmount = quoteAmountInput ? Number(quoteAmountInput) : null
      if (paidTouched) write.paid = paidNow
      const moneyOk = await saveOrderAmount(newItem.id, write)
      if (!moneyOk) {
        setSavingOrder(false)
        setFormError('금액이나 입금 표시를 서버에 저장하지 못했습니다. 주문 내용은 바꾸지 않았습니다.')
        setSyncState('error')
        return
      }
      moneySaved = true
    }
    const ok = editingOrderId
      ? await updateOrder(newItem, { includeMoney: false })
      : await insertOrder(dateKey, newItem)
    if (!ok) {
      setSavingOrder(false)
      setFormError(
        moneySaved
          ? '주문 내용을 서버에 저장하지 못했습니다. 금액 표시만 반영되었을 수 있습니다. 다시 눌러 주세요.'
          : editingOrderId
            ? '서버에 저장하지 못했습니다. 할일 목록의 원래 발주서는 그대로입니다.'
            : '서버에 저장하지 못했습니다. 다시 눌러 주세요.'
      )
      setSyncState('error')
      return
    }
    setOrderList(prev => {
      const exists = prev.some(order => order.id === newItem.id)
      return exists ? prev.map(order => (order.id === newItem.id ? newItem : order)) : [...prev, newItem]
    })
    const stockNote = editingOrderId && !previous
      ? '발주서는 저장했습니다. 이전 수량을 찾지 못해 티셔츠 재고는 바꾸지 않았습니다.'
      : await applyTshirtStockDelta(previous?.orderBlocks ?? [], prepared)
    setSavingOrder(false)
    setSaveNotice('')
    setStockWarning(stockNote)
    syncSavedOrder(newItem)
    setListAddMessage(editingOrderId ? '수정한 내용이 저장되었습니다.' : '목록에 추가되었습니다.')
    setTimeout(() => setListAddMessage(''), 2000)
    clearDraft()
    setScreen('main')
  }, [
    savingOrder,
    ordererName,
    orderChannel,
    deliveryDate,
    deliveryDateOther,
    orderBlocks,
    memo,
    quoteAmountInput,
    paidNow,
    editingOrderId,
    editingDateKey,
    dueDateInput,
    originalDueDate,
    dueDateTouched,
    amountTouched,
    paidTouched,
    taxInvoice,
    quick,
    parcel,
    visitPickup,
    clearDraft,
    syncSavedOrder,
  ])

  const removeOrderFromList = useCallback((id: string) => {
    void deleteOrder(id).then(ok => {
      if (!ok) {
        setSaveNotice('서버에서 지우지 못했습니다. 목록에 그대로 둡니다.')
        setSyncState('error')
        return
      }
      setExpandedOrderId(prev => (prev === id ? null : prev))
      setSelectedOrderIds(prev => prev.filter(value => value !== id))
      setOrderList(prev => prev.filter(item => item.id !== id))
      syncDeletedOrder(id)
      if (editingOrderId === id) {
        setEditingOrderId(null)
        setEditingDateKey(null)
      }
      setSaveNotice('')
    })
  }, [editingOrderId, syncDeletedOrder])

  const startEditOrder = useCallback((item: OrderListItem) => {
    if (!item.orderBlocks?.length) return
    const blocks = item.orderBlocks
    const first = blocks[0]
    const rest = blocks.slice(1)

    setOrdererName(item.ordererName)
    setOrderChannel(item.orderChannel)
    setTaxInvoice(!!item.taxInvoice)
    setQuick(!!item.quick)
    setParcel(!!item.parcel)
    setVisitPickup(!!item.visitPickup)
    setDeliveryDate(item.deliveryDate ?? '')
    setDeliveryDateOther(item.deliveryDateOther ?? '')
    const scheduled = scheduledDueDay(item)
    setDueDateInput(item.dueDate || (scheduled ? dateKeyFromDate(scheduled) : ''))
    setOriginalDueDate(item.dueDate ?? '')
    setDueDateTouched(false)
    setMemo(item.memo ?? '')
    setQuoteAmountInput(item.quoteAmount == null ? '' : String(item.quoteAmount))
    setPaidNow(!!item.paid)
    setOrderBlocks(rest)
    setEditingOrderId(item.id)
    setEditingDateKey(orderDateKey(item))
    setAmountTouched(false)
    setPaidTouched(false)
    setEditingPrependNextBlock(true)
    setSaveNotice('')
    setFormError('')
    setImageNotice('')
    setUvItems([])
    setExpenseContent('')
    setExpenseAmount('')

    switch (first.orderType) {
      case 'pop':
        setPopItems(first.popItems ?? [])
        setStickerItems([])
        setDtfItems([])
        setCardBannerItems([])
        setTshirtItem(initialTshirt)
        setOrderType('pop')
        setScreen('pop')
        break
      case 'sticker':
        setPopItems([])
        setStickerItems(first.stickerItems ?? [])
        setDtfItems([])
        setCardBannerItems([])
        setTshirtItem(initialTshirt)
        setOrderType('sticker')
        setScreen('sticker')
        break
      case 'dtf':
        setPopItems([])
        setStickerItems([])
        setDtfItems(first.dtfItems ?? [])
        setCardBannerItems([])
        setTshirtItem(initialTshirt)
        setOrderType('dtf')
        setScreen('dtf')
        break
      case 'uv':
        setPopItems([])
        setStickerItems([])
        setDtfItems([])
        setUvItems(first.uvItems?.length ? first.uvItems : [{ size: '', quantity: 0 }])
        setCardBannerItems([])
        setTshirtItem(initialTshirt)
        setOrderType('uv')
        setScreen('uv')
        break
      case 'expense':
        setPopItems([])
        setStickerItems([])
        setDtfItems([])
        setCardBannerItems([])
        setTshirtItem(initialTshirt)
        setExpenseContent(first.expenseItem?.content ?? '')
        setExpenseAmount(
          item.quoteAmount == null
            ? first.expenseItem?.amount
              ? String(Math.abs(first.expenseItem.amount))
              : ''
            : String(Math.abs(item.quoteAmount))
        )
        setOrderType('expense')
        setScreen('expense')
        break
      case 'businesscard':
      case 'banner':
        setPopItems([])
        setStickerItems([])
        setDtfItems([])
        setCardBannerItems(first.cardBannerItems ?? [])
        setTshirtItem(initialTshirt)
        setOrderType(first.orderType)
        setScreen('cardbanner')
        break
      case 'tshirt':
        setPopItems([])
        setStickerItems([])
        setDtfItems([])
        setCardBannerItems([])
        setTshirtItem(
          first.tshirtItem
            ? {
                ...first.tshirtItem,
                designImages: [...(first.tshirtItem.designImages ?? [])],
                sizes: { ...(first.tshirtItem.sizes ?? {}) },
                kidsSizes: [...(first.tshirtItem.kidsSizes ?? [])],
              }
            : initialTshirt
        )
        setOrderType('tshirt')
        setScreen('tshirt')
        break
    }
  }, [])

  const clearOrderList = useCallback(() => {
    if (orderList.length === 0) return
    if (!window.confirm('모든 목록의 발주서를 삭제할까요? 가계부에서도 지워집니다.')) return
    void Promise.all(orderList.map(async item => ({ id: item.id, ok: await deleteOrder(item.id) }))).then(results => {
      const failed = new Set(results.filter(result => !result.ok).map(result => result.id))
      setOrderList(prev => prev.filter(item => failed.has(item.id)))
      results.filter(result => result.ok).forEach(result => syncDeletedOrder(result.id))
      setSelectedOrderIds(prev => prev.filter(id => failed.has(id)))
      setSaveNotice(failed.size ? '일부 발주서를 서버에서 지우지 못했습니다. 남은 건은 목록에 그대로 둡니다.' : '')
      if (failed.size) setSyncState('error')
    })
  }, [orderList, syncDeletedOrder])

  const completeOrder = useCallback((item: OrderListItem) => {
    if (!window.confirm('할일 목록에서 뺄까요? 가계부 기록은 그대로 남습니다.')) return
    const next = { ...item, completed: true, completedOn: getDateKey(), completedAt: new Date().toISOString(), dateKey: orderDateKey(item) }
    void updateOrder(next, { includeMoney: false }).then(ok => {
      if (!ok) {
        setSaveNotice('서버에 저장하지 못했습니다. 완료 처리가 반영되지 않았습니다.')
        setSyncState('error')
        return
      }
      setOrderList(prev => prev.filter(order => order.id !== item.id))
      setDoneToday(prev => [next, ...prev.filter(order => order.id !== next.id)])
      syncCompletedOrder(next)
      setSelectedOrderIds(prev => prev.filter(id => id !== item.id))
      setLedgerOrders(prev => prev.map(order => (order.id === item.id ? next : order)))
      setSaveNotice('')
    })
  }, [syncCompletedOrder])

  const restoreToday = useCallback((item: OrderListItem) => {
    const next = { ...item, completed: false }
    delete next.completedOn
    void updateOrder(next, { includeMoney: false }).then(ok => {
      if (!ok) {
        setLedgerNotice('완료를 대기로 복구하지 못했습니다.')
        setSaveNotice('완료를 대기로 복구하지 못했습니다.')
        setSyncState('error')
        return
      }
      setDoneToday(prev => prev.filter(order => order.id !== item.id))
      setOrderList(prev => (prev.some(order => order.id === next.id) ? prev : [next, ...prev]))
      setLedgerOrders(prev => prev.map(order => (order.id === next.id ? next : order)))
      setLedgerNotice('')
      setSaveNotice('')
    })
  }, [])

  const toggleSelected = useCallback((id: string) => {
    setPrintNotice('')
    setSelectedOrderIds(prev => (prev.includes(id) ? prev.filter(value => value !== id) : [...prev, id]))
  }, [])

  const removeLedgerOrder = useCallback((item: OrderListItem) => {
    const name = item.ordererName || '이 발주서'
    if (!window.confirm(`${name} 건을 가계부에서 뺄까요? 반품·환불로 장부에서 지우고, 할일 목록에 남아 있어도 함께 사라집니다.`)) return
    void deleteOrder(item.id).then(ok => {
      if (!ok) {
        setLedgerNotice('서버에 연결되지 않아 가계부에서 빼지 못했습니다.')
        return
      }
      setLedgerOrders(prev => prev.filter(order => order.id !== item.id))
      setOrderList(prev => prev.filter(order => order.id !== item.id))
      syncDeletedOrder(item.id)
      setSelectedOrderIds(prev => prev.filter(id => id !== item.id))
      setExpandedOrderId(prev => (prev === item.id ? null : prev))
    })
  }, [syncDeletedOrder])

  const saveOrderMoney = useCallback((item: OrderListItem, patch: { quoteAmount?: number | null; paid?: boolean }) => {
    const nextPatch = { ...patch }
    if (orderIsExpense(item) && typeof nextPatch.quoteAmount === 'number') {
      nextPatch.quoteAmount = signedExpenseAmount(nextPatch.quoteAmount)
    }
    const next = { ...item, ...nextPatch, dateKey: orderDateKey(item) }
    return saveOrderAmount(item.id, nextPatch).then(async saved => {
      const ok = saved || (await updateOrder(next, { includeMoney: true }))
      if (!ok) {
        setLedgerNotice('서버에 저장하지 못했습니다. 금액과 입금 표시는 이전 값으로 남습니다.')
        setSyncState('error')
        return false
      }
      setOrderList(prev => prev.map(order => (order.id === item.id ? { ...order, ...nextPatch, dateKey: next.dateKey } : order)))
      setLedgerOrders(prev => prev.map(order => (order.id === item.id ? { ...order, ...nextPatch, dateKey: next.dateKey } : order)))
      return true
    })
  }, [])

  const loadLedger = useCallback((monthKey: string) => {
    setLedgerMonth(monthKey)
    const local = orderList.filter(item => orderDateKey(item).startsWith(monthKey))
    if (!supabase) {
      setLedgerOrders(local)
      setLedgerNotice('동기화가 꺼져 있어, 이 화면에 있는 발주서만 집계됩니다.')
      setLedgerLoading(false)
      return
    }
    setLedgerLoading(true)
    setLedgerNotice('')
    fetchOrdersForMonth(monthKey, getLedgerSession()).then(({ orders, error }) => {
      setLedgerOrders(mergeMonthOrders(orders, local, monthKey))
      setLedgerNotice(error ? '서버에 연결되지 않아, 이 화면에 있는 발주서를 가계부에 표시합니다.' : '')
      setSyncState(error ? 'error' : 'on')
      setLedgerLoading(false)
    })
  }, [orderList])

  const openPrintView = useCallback(() => {
    const chosen = orderList.filter(item => selectedOrderIds.includes(item.id))
    if (chosen.length === 0) {
      setPrintNotice('출력할 발주서를 체크해 주세요.')
      return
    }
    setPrintNotice('')
    const win = window.open('', '_blank')
    if (!win) return
    win.document.write(buildOrdersPrintHtml(chosen))
    win.document.close()
    win.focus()
    setTimeout(() => win.print(), 300)
  }, [orderList, selectedOrderIds])

  const visibleIds = orderList.map(item => item.id)
  const allSelected = visibleIds.length > 0 && visibleIds.every(id => selectedOrderIds.includes(id))
  const toggleSelectAll = () => {
    setPrintNotice('')
    setSelectedOrderIds(allSelected ? [] : visibleIds)
  }

  const moveOrderInLists = (id: string, lane: string, index: number) => {
    const prev = orderListRef.current
    const next = moveOrder(prev, id, lane, index, orderLists)
    if (!next) return
    setOrderList(next)
    const changed = next.filter(item => {
      const before = prev.find(order => order.id === item.id)
      return !!before && (before.listLane !== item.listLane || before.listRank !== item.listRank)
    })
    void Promise.all(changed.map(item => updateOrder(item, { includeMoney: false }))).then(results => {
      if (results.some(ok => !ok)) {
        setSaveNotice('순서를 서버에 저장하지 못했습니다. 이 화면에서는 바뀐 순서로 보입니다.')
        setSyncState('error')
      }
    })
  }

  const listsLive = useRef(orderLists)
  listsLive.current = orderLists

  const persistLists = (next: OrderListDef[]) => {
    const cleaned = withBuiltinLists(next)
    listsLive.current = cleaned
    setOrderLists(cleaned)
    setListEditError('')
    void saveOrderLists(cleaned).then(ok => {
      if (!ok) setListEditError('목록 변경을 서버에 저장하지 못했습니다. 이 화면에는 보입니다.')
    })
  }

  const renameList = (id: string, name: string) => {
    const next = listsLive.current.map(list => (list.id === id ? { ...list, name } : list))
    listsLive.current = next
    setOrderLists(next)
  }

  const commitListName = (id: string, raw: string) => {
    const name = raw.trim()
    const fallback = id === 'print' ? '할일 목록' : id === 'final' ? '최종 목록' : '목록'
    persistLists(listsLive.current.map(list => (list.id === id ? { ...list, name: name || fallback } : list)))
  }

  const chooseListTone = (id: string, tone: string) => {
    setColorListId(null)
    persistLists(listsLive.current.map(list => (list.id === id ? { ...list, tone } : list)))
  }

  const startListDrag = (event: ReactPointerEvent<HTMLButtonElement>, index: number) => {
    if (event.button !== 0) return
    event.preventDefault()
    const held = window.scrollY
    const root = document.documentElement
    const previous = root.style.overflow
    let pinning = false
    const pin = () => {
      if (pinning || window.scrollY === held) return
      pinning = true
      window.scrollTo(0, held)
      pinning = false
    }
    const origin = listsLive.current.map(list => list.id).join('|')
    let from = index
    const blockTouch = (ev: Event) => {
      ev.preventDefault()
    }
    const move = (ev: PointerEvent) => {
      ev.preventDefault()
      pin()
      const row = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>('[data-list-index]')
      if (!row) return
      const over = Number(row.dataset.listIndex)
      if (!Number.isInteger(over) || over === from) return
      const next = listsLive.current.slice()
      const [item] = next.splice(from, 1)
      next.splice(over, 0, item)
      listsLive.current = next
      from = over
      setOrderLists(next)
    }
    const end = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      window.removeEventListener('scroll', pin)
      window.removeEventListener('touchmove', blockTouch)
      root.style.overflow = previous
      window.scrollTo(0, held)
      if (listsLive.current.map(list => list.id).join('|') !== origin) persistLists(listsLive.current)
    }
    window.addEventListener('pointermove', move, { passive: false })
    window.addEventListener('touchmove', blockTouch, { passive: false })
    window.addEventListener('scroll', pin)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    root.style.overflow = 'hidden'
    pin()
  }

  const addCustomList = (name: string) => {
    const trimmed = name.trim()
    if (!trimmed) return
    setNewListName('')
    persistLists([...orderLists, { id: `list-${Date.now()}`, name: trimmed }])
  }

  const removeCustomList = (id: string) => {
    if (id === 'print' || id === 'final') return
    if (orderListRef.current.some(item => item.listLane === id)) {
      setListEditError('발주서가 들어 있는 목록은 비운 뒤에 지울 수 있습니다.')
      return
    }
    persistLists(orderLists.filter(list => list.id !== id))
  }

  const openShop = async () => {
    if (gateChecking) return
    const password = gatePassword.trim()
    if (!password) {
      setGateError('비밀번호를 입력해 주세요.')
      return
    }
    setGateChecking(true)
    setGateError('')
    const result = { ok: await matchesShopPin(password) }
    setGateChecking(false)
    if (!result.ok) {
      setGateError(shopPinMessage() || '비밀번호가 맞지 않습니다.')
      return
    }
    setGatePassword('')
    setShopOpen(true)
    window.dispatchEvent(new Event('bubupop-shop-open'))
  }

  const saveShopPin = async () => {
    if (pinSaving) return
    const current = pinCurrent.trim()
    const next = pinNext.trim()
    const again = pinAgain.trim()
    setPinNotice('')
    if (!current || !next || !again) {
      setPinError('기존 비밀번호, 바꿀 비밀번호, 확인을 모두 입력해 주세요.')
      return
    }
    if (next !== again) {
      setPinError('바꿀 비밀번호가 서로 다릅니다.')
      return
    }
    if (!newPinAccepted(next)) {
      setPinError('새 비밀번호는 6자리 이상으로 정해 주세요.')
      return
    }
    setPinSaving(true)
    setPinError('')
    const result = await changeShopPin(current, next)
    setPinSaving(false)
    if (result === 'wrong') {
      setPinError(shopPinMessage() || '기존 비밀번호가 맞지 않습니다.')
      return
    }
    if (result === 'short') {
      setPinError(shopPinMessage() || '새 비밀번호는 6자리 이상으로 정해 주세요.')
      return
    }
    if (result === 'save') {
      setPinError(shopPinMessage() || '비밀번호를 서버에 저장하지 못했습니다.')
      return
    }
    setPinCurrent('')
    setPinNext('')
    setPinAgain('')
    setPinNotice('비밀번호를 바꿨습니다. 다른 기기는 다시 로그인합니다.')
  }

  const keptDueKey = editingOrderId ? (dueDateTouched ? dueDateInput.trim() : originalDueDate) : ''

  const dueDateEditor = editingOrderId ? (
    <label className={styles.labelBlockSummary}>
      <span className={styles.summaryLabel}>납기일</span>
      <input
        type="date"
        className={styles.input}
        value={dueDateInput}
        onChange={e => {
          setDueDateTouched(true)
          setDueDateInput(e.target.value)
        }}
      />
      <span className={styles.hint}>작성일과 가계부 날짜는 그대로 두고, 이 발주서의 납기일만 바꿉니다.</span>
    </label>
  ) : null

  const extraChecks = [
    { label: '세금계산서 발행', on: taxInvoice, toggle: () => setTaxInvoice(value => !value) },
    { label: '퀵', on: quick, toggle: () => setQuick(value => !value) },
    { label: '택배', on: parcel, toggle: () => setParcel(value => !value) },
    { label: '방문수령', on: visitPickup, toggle: () => setVisitPickup(value => !value) },
  ]
  const checkFields = (
    <section className={styles.section}>
      <h2 className={styles.sectionTitle}>추가체크</h2>
      <div className={styles.choiceGrid}>
        {extraChecks.map(item => (
          <button
            key={item.label}
            type="button"
            className={item.on ? styles.choiceOn : styles.choiceBtn}
            aria-pressed={item.on}
            onClick={item.toggle}
          >
            {item.label}
          </button>
        ))}
      </div>
    </section>
  )

  const stockSyncText = stockLink === 'auth'
    ? '로그인이 만료되었습니다. 다시 들어가 주세요.'
    : stockLink === 'error'
      ? '재고 연결 실패'
      : stockLink === 'missing'
        ? '재고 표가 아직 없습니다.'
        : stockSyncedAt
          ? `최근 재고 확인 일자 ${new Date(stockSyncedAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}`
          : ''

  if (!shopOpen) {
    return (
      <div className={styles.wrapper}>
        <h1 className={styles.title}>발주서 발행기</h1>
        <form
          className={styles.section}
          onSubmit={event => {
            event.preventDefault()
            void openShop()
          }}
        >
          <h2 className={styles.sectionTitle}>비밀번호</h2>
          <input
            type="password"
            className={styles.input}
            value={gatePassword}
            onChange={e => setGatePassword(e.target.value)}
            autoFocus
            autoComplete="current-password"
          />
          <p className={styles.hint}>6자리 이상을 권장합니다. 지금 쓰는 비밀번호로 들어간 뒤 바꿔 주세요.</p>
          {stockLink === 'auth' ? <p className={styles.ledgerPwError}>로그인이 만료되었습니다. 다시 들어가 주세요.</p> : null}
          <button type="submit" className={`${styles.pdfBtn} ${styles.gateSubmit}`} disabled={gateChecking}>
            {gateChecking ? '확인 중' : '들어가기'}
          </button>
          {gateError ? <p className={styles.ledgerPwError}>{gateError}</p> : null}
        </form>
      </div>
    )
  }

  const proofLayer = proofItem ? <ProofDialog item={proofItem} onClose={() => setProofItem(null)} /> : null

  if (screen === 'ledger') {
    return (
      <LedgerView
        monthKey={ledgerMonth}
        orders={ledgerOrders}
        loading={ledgerLoading}
        synced={syncState === 'on'}
        notice={ledgerNotice}
        onBack={goMain}
        onShiftMonth={delta => loadLedger(shiftMonth(ledgerMonth, delta))}
        onSave={saveOrderMoney}
        onRemove={removeLedgerOrder}
        doneToday={doneToday}
        onRestore={restoreToday}
      />
    )
  }

  if (screen === 'stock') {
    return (
      <InventoryView
        snapshot={inventory}
        groupId={stockGroupId}
        focusItemId={stockItemId}
        onGroup={setStockGroupId}
        onFocusItem={setStockItemId}
        onChanged={refreshInventory}
        onOrders={leaveStock}
        pendingChecks={checkJobs.length}
        onRetryChecks={() => { void retryChecks() }}
        syncLabel={stockSyncText}
      />
    )
  }

  if (screen === 'main' && boardOpen) {
    return (
      <>
        {proofLayer}
        <ProgressBoard
          orders={orderList}
          lists={orderLists}
          refreshing={boardRefreshing}
          moveError={boardMoveError}
          onRefresh={() => { void reloadBoard() }}
          onClose={() => setBoardOpen(false)}
          onMoveGroup={moveBoardGroup}
          onMoveDate={moveBoardDate}
          onProof={setProofItem}
          onEdit={item => {
            setBoardOpen(false)
            startEditOrder(item)
          }}
        />
      </>
    )
  }

  if (screen === 'main') {
    return (
      <div className={styles.wrapper}>
        {proofLayer}
        <div className={styles.titleRow}>
          <div className={styles.titleActions}>
            <button type="button" className={styles.boardToggle} onClick={() => setRecurOpen(true)}>
              반복 일정 관리
            </button>
            <button
              type="button"
              className={styles.boardToggle}
              onClick={() => {
                setBoardOpen(true)
                void reloadBoard()
              }}
            >
              작업진행판
            </button>
          </div>
          <h1 className={styles.title}>발주서 발행기</h1>
        </div>
        <ShopNav alert={tabAlert} current="orders" syncState={syncState} onOrders={goMain} onStock={openStockScreen} />
        {draftOffer ? (
          <div className={styles.editBanner}>
            <p>작성 중이던 발주서가 있습니다. 고객 정보는 이 브라우저에만 12시간 보관됩니다.</p>
            <button type="button" className={styles.ledgerMonthBtn} onClick={acceptDraft}>이어하기</button>
            <button type="button" className={styles.ledgerMonthBtn} onClick={() => { clearOrderDraft(); setDraftOffer(null) }}>지우기</button>
          </div>
        ) : null}
        {checkJobs.length > 0 ? (
          <p className={styles.stockHint}>
            재고 확인 요청 {checkJobs.length}건이 서버에 전달되지 않았습니다. 발주서는 그대로입니다.
            <button type="button" className={styles.ledgerMonthBtn} onClick={() => { void retryChecks() }}>다시 시도</button>
          </p>
        ) : null}
        {stockNotice ? <p className={styles.stockHint}>{stockNotice}</p> : null}
        {stockWarning ? (
          <div className={styles.stockWarnBanner} role="alert">
            <p>{stockWarning}</p>
            <button type="button" className={styles.ledgerMonthBtn} onClick={() => setStockWarning('')}>닫기</button>
          </div>
        ) : null}
        {editingOrderId ? (
          <div className={styles.editBanner}>
            <p>수정 중입니다. 발주서 생성을 눌러야 반영되고, 그 전에 나가도 원래 발주서는 남습니다.</p>
            <button type="button" className={styles.ledgerMonthBtn} onClick={cancelEdit}>
              수정 취소
            </button>
          </div>
        ) : null}

        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>주문자 이름</h2>
          <input
            type="text"
            className={styles.input}
            value={ordererName}
            onChange={e => setOrdererName(e.target.value)}
            placeholder="주문자 이름을 입력하세요"
          />
        </section>

        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>주문채널</h2>
          <div className={styles.choiceGrid}>
            {ORDER_CHANNEL_OPTIONS.map(opt => (
              <button
                key={opt}
                type="button"
                className={orderChannel === opt ? styles.choiceOn : styles.choiceBtn}
                onClick={() => setOrderChannel(orderChannel === opt ? '' : opt)}
              >
                {opt}
              </button>
            ))}
          </div>
        </section>

        {checkFields}

        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>수령일자</h2>
          <div className={styles.deliveryOptions}>
            {DELIVERY_DATE_OPTIONS.map(opt => (
              <label key={opt.value} className={styles.radioLabel}>
                <input
                  type="radio"
                  name="deliveryDate"
                  value={opt.value}
                  checked={deliveryDate === opt.value}
                  onChange={() => setDeliveryDate(opt.value)}
                />
                <span
                  className={
                    'bold' in opt && opt.bold && 'red' in opt && opt.red
                      ? styles.deliveryUrgent
                      : undefined
                  }
                >
                  {opt.label}
                </span>
              </label>
            ))}
          </div>
          {deliveryDate === 'other' && (
            <input
              type="text"
              className={styles.input}
              value={deliveryDateOther}
              onChange={e => setDeliveryDateOther(e.target.value)}
              placeholder="수령일자 직접 입력"
              style={{ marginTop: 8 }}
            />
          )}
          {dueDateEditor}
        </section>

        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>주문 제품</h2>
          <select
            className={styles.select}
            value={orderType ?? ''}
            onChange={e => {
              const v = e.target.value as OrderType | ''
              if (v) goToOrderDetail(v)
            }}
          >
            <option value="">선택 (선택 시 해당 화면으로 이동)</option>
            {(Object.keys(ORDER_TYPE_LABELS) as OrderType[]).map(type => (
              <option key={type} value={type}>{ORDER_TYPE_LABELS[type]}</option>
            ))}
          </select>
        </section>

        {orderBlocks.length > 0 && (
          <section className={styles.section}>
            <h2 className={styles.sectionTitle}>작성 중인 발주서</h2>
            <pre className={styles.orderPreview}>{formatOrderText({
              ordererName,
              orderChannel,
              deliveryDate,
              deliveryDateOther,
              memo,
              orderBlocks,
              writtenAt: editingDateKey ? (dateFromKey(editingDateKey) ?? undefined) : undefined,
              dueDate: keptDueKey || undefined,
              taxInvoice,
              quick,
              parcel,
              visitPickup,
              asOf: editingOrderId ? new Date() : undefined,
            })}</pre>
          </section>
        )}

        <OrderQueues
          orders={orderList}
          selectedIds={selectedOrderIds}
          expandedId={expandedOrderId}
          editingId={editingOrderId}
          saveNotice={saveNotice}
          printNotice={printNotice}
          allSelected={allSelected}
          onToggleSelected={toggleSelected}
          onToggleExpanded={id => setExpandedOrderId(prev => (prev === id ? null : id))}
          onProof={setProofItem}
          onEdit={startEditOrder}
          onComplete={completeOrder}
          onDelete={removeOrderFromList}
          onToggleSelectAll={toggleSelectAll}
          onPrint={openPrintView}
          onClear={clearOrderList}
          onMove={moveOrderInLists}
          lists={orderLists}
          checks={inventory.requests}
          onSaveCheck={saveCheck}
          onOpenStock={openStock}
        />

        {askLedgerPw ? (
          <form
            className={styles.ledgerPwBox}
            onSubmit={e => {
              e.preventDefault()
              if (ledgerPwChecking) return
              setLedgerPwChecking(true)
              setLedgerPwError('')
              void matchesSharedLedgerPassword(ledgerPwInput).then(({ ok }) => {
                setLedgerPwChecking(false)
                if (!ok) {
                  setLedgerPwError('비밀번호가 맞지 않습니다.')
                  return
                }
                setAskLedgerPw(false)
                setLedgerPwInput('')
                setLedgerPwError('')
                loadLedger(currentMonthKey())
                fetchTodayCompleted().then(({ orders, error }) => {
                  if (!error) setDoneToday(orders)
                })
                setScreen('ledger')
              })
            }}
          >
            <input
              type="password"
              value={ledgerPwInput}
              onChange={e => setLedgerPwInput(e.target.value)}
              placeholder="비밀번호"
              autoFocus
            />
            {ledgerPwError ? <p className={styles.ledgerPwError}>{ledgerPwError}</p> : null}
            <div className={styles.ledgerPwActions}>
              <button type="submit" className={styles.ledgerMonthBtn} disabled={ledgerPwChecking}>
                {ledgerPwChecking ? '확인 중' : '확인'}
              </button>
              <button
                type="button"
                className={styles.ledgerMonthBtn}
                onClick={() => {
                  setAskLedgerPw(false)
                  setLedgerPwInput('')
                  setLedgerPwError('')
                }}
              >
                취소
              </button>
            </div>
          </form>
        ) : null}
        <div className={styles.shopTools}>
          <button type="button" className={styles.listEditBtn} onClick={() => setListEditOpen(open => !open)}>
            목록 수정
          </button>
        {listEditOpen ? (
          <div className={styles.listEditor}>
            {orderLists.map((list, index) => (
              <div key={list.id} className={styles.listEditorItem}>
                <div className={styles.listEditorRow} data-list-index={index}>
                  <button
                    type="button"
                    className={styles.listSwatch}
                    data-tone={listTone(list)}
                    aria-label={`${list.name} 색상`}
                    aria-expanded={colorListId === list.id}
                    onClick={() => setColorListId(current => (current === list.id ? null : list.id))}
                  />
                  <input
                    className={styles.input}
                    value={list.name}
                    aria-label={`${list.name} 이름`}
                    onChange={event => renameList(list.id, event.target.value)}
                    onBlur={event => commitListName(list.id, event.target.value)}
                  />
                  {list.id === 'print' || list.id === 'final' ? null : (
                    <button type="button" className={styles.laneRemove} onClick={() => removeCustomList(list.id)}>
                      삭제
                    </button>
                  )}
                  <button
                    type="button"
                    className={styles.listDrag}
                    aria-label="목록 순서 바꾸기"
                    onPointerDown={event => startListDrag(event, index)}
                  >
                    <svg viewBox="0 0 18 18" aria-hidden="true">
                      <path d="M3 5h12M3 9h12M3 13h12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                    </svg>
                  </button>
                </div>
                {colorListId === list.id ? (
                  <div className={styles.tonePalette} role="group" aria-label="목록 색">
                    {LIST_TONE_CHOICES.map(choice => (
                      <button
                        key={choice.id}
                        type="button"
                        className={styles.tonePick}
                        data-tone={choice.id}
                        aria-label={choice.label}
                        aria-pressed={listTone(list) === choice.id}
                        onClick={() => chooseListTone(list.id, choice.id)}
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            ))}
            <form
              className={styles.listEditorAdd}
              onSubmit={event => {
                event.preventDefault()
                addCustomList(newListName)
              }}
            >
              <input
                className={styles.input}
                value={newListName}
                onChange={event => setNewListName(event.target.value)}
                placeholder="새 목록 이름"
                aria-label="새 목록 이름"
              />
              <button type="submit" className={styles.ledgerMonthBtn}>
                목록 추가
              </button>
            </form>
            {listEditError ? <p className={styles.ledgerPwError}>{listEditError}</p> : null}
          </div>
        ) : null}
          <button
            type="button"
            className={styles.ledgerBtn}
            onClick={() => {
              setAskLedgerPw(true)
              setLedgerPwError('')
            }}
          >
            월별 가계부
          </button>
          <button type="button" className={styles.pinIconBtn} onClick={() => setPinOpen(open => !open)}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="5" y="11" width="14" height="9" rx="2" fill="none" stroke="currentColor" strokeWidth="2" />
              <path d="M8 11V8a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" strokeWidth="2" />
            </svg>
            패스워드변경
          </button>
          {pinOpen ? (
            <form
              className={styles.ledgerPwBox}
              onSubmit={event => {
                event.preventDefault()
                void saveShopPin()
              }}
            >
              <input
                type="password"
                value={pinCurrent}
                onChange={e => setPinCurrent(e.target.value)}
                placeholder="기존 비밀번호"
                autoComplete="current-password"
              />
              <input
                type="password"
                value={pinNext}
                onChange={e => setPinNext(e.target.value)}
                placeholder="바꿀 비밀번호"
                autoComplete="new-password"
              />
              <input
                type="password"
                value={pinAgain}
                onChange={e => setPinAgain(e.target.value)}
                placeholder="바꿀 비밀번호 한 번 더"
                autoComplete="new-password"
              />
              <p className={styles.hint}>새 비밀번호는 6자리 이상입니다. 바꾸면 다른 기기는 다시 로그인합니다.</p>
              {pinFailures != null ? <p className={styles.hint}>최근 15분 로그인 실패 {pinFailures}건</p> : null}
              {pinError ? <p className={styles.ledgerPwError}>{pinError}</p> : null}
              {pinNotice ? <p className={styles.hint}>{pinNotice}</p> : null}
              <button type="submit" className={styles.ledgerMonthBtn} disabled={pinSaving}>
                {pinSaving ? '저장 중' : '변경'}
              </button>
            </form>
          ) : null}
        </div>
        {recurOpen ? (
          <RecurringTasksModal
            lists={orderLists}
            onClose={() => setRecurOpen(false)}
            onGenerated={() => { void reloadBoard(true) }}
          />
        ) : null}
      </div>
    )
  }

  if (screen === 'pop') {
    return (
      <div className={`${styles.wrapper} ${styles.wrapperWide} ${styles.wrapperWithFixed}`}>
        <div className={styles.fixedHeader}>
          <button type="button" className={styles.backBtn} onClick={goMain}>← 메인화면</button>
          <button type="button" className={styles.backBtn} onClick={openStockScreen}>재고 보기</button>
        </div>
        <div className={styles.screenHeader}>
          <h1 className={styles.screenTitle}>POP</h1>
        </div>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>사이즈</th>
              <th>수량</th>
              <th>메모</th>
              <th>삭제</th>
            </tr>
          </thead>
          <tbody>
            {popItems.map((item, i) => (
              <tr key={i}>
                <td>
                  {item.size === POP_CUSTOM_SIZE_VALUE ? (
                    <div className={styles.customSizeRow}>
                      <span className={styles.customSizeLabel}>가로</span>
                      <input
                        type="text"
                        value={item.customWidth ?? ''}
                        onChange={e => updatePopItem(i, 'customWidth', e.target.value)}
                        className={styles.customSizeInput}
                      />
                      <span>×</span>
                      <span className={styles.customSizeLabel}>세로</span>
                      <input
                        type="text"
                        value={item.customHeight ?? ''}
                        onChange={e => updatePopItem(i, 'customHeight', e.target.value)}
                        className={styles.customSizeInput}
                      />
                    </div>
                  ) : item.size === POP_OTHER_PRODUCT_VALUE ? (
                    <input
                      type="text"
                      placeholder="기타제품명 입력"
                      value={item.customProductName ?? ''}
                      onChange={e => updatePopItem(i, 'customProductName', e.target.value)}
                      className={styles.tableInputText}
                    />
                  ) : (
                    <select
                      value={item.size}
                      onChange={e => updatePopItem(i, 'size', e.target.value)}
                    >
                      <option value="">선택</option>
                      {POP_SIZES.map(s => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                      <option value={POP_CUSTOM_SIZE_VALUE}>{POP_CUSTOM_SIZE_VALUE}</option>
                      <option value={POP_OTHER_PRODUCT_VALUE}>{POP_OTHER_PRODUCT_VALUE}</option>
                    </select>
                  )}
                </td>
                <td>
                  <input
                    type="number"
                    min={0}
                    value={item.quantity || ''}
                    onChange={e => updatePopItem(i, 'quantity', Number(e.target.value) || 0)}
                  />
                </td>
                <td>
                  <input
                    type="text"
                    placeholder="주문 상세"
                    value={item.memo ?? ''}
                    onChange={e => updatePopItem(i, 'memo', e.target.value)}
                    className={styles.tableMemoInput}
                  />
                </td>
                <td>
                  <button type="button" className={styles.rowDeleteBtn} onClick={() => removePopItem(i)}>삭제</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <button type="button" className={styles.addRowBtn} onClick={addPopItem}>+ 수량 추가</button>
        <button type="button" className={styles.addItemBtn} onClick={clearCurrentProductAndGoMain}>주문품목 추가 하기</button>
        <button type="button" className={`${styles.nextBtn} ${styles.nextBtnRed}`} onClick={goSummary}>다음으로</button>
      </div>
    )
  }

  if (screen === 'sticker') {
    return (
      <div className={`${styles.wrapper} ${styles.wrapperWide} ${styles.wrapperWithFixed}`}>
        <div className={styles.fixedHeader}>
          <button type="button" className={styles.backBtn} onClick={goMain}>← 메인화면</button>
          <button type="button" className={styles.backBtn} onClick={openStockScreen}>재고 보기</button>
        </div>
        <div className={styles.screenHeader}>
          <h1 className={styles.screenTitle}>스티커</h1>
        </div>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>재질</th>
              <th>사이즈 (가로×세로)</th>
              <th>수량</th>
              <th>메모</th>
              <th>삭제</th>
            </tr>
          </thead>
          <tbody>
            {stickerItems.map((item, i) => (
              <tr key={i}>
                <td className={styles.stickerMaterialCell}>
                  <select
                    value={item.material}
                    onChange={e => updateStickerItem(i, 'material', e.target.value)}
                    className={styles.stickerMaterialSelect}
                  >
                    <option value="">선택</option>
                    {STICKER_MATERIALS.map(m => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </select>
                </td>
                <td className={styles.stickerSizeCell}>
                  <div className={styles.stickerSizeCol}>
                    <label className={styles.stickerSizeLabel}>
                      <span>가로</span>
                      <input
                        type="text"
                        value={item.width ?? ''}
                        onChange={e => updateStickerItem(i, 'width', e.target.value)}
                        className={styles.stickerSizeInput}
                      />
                    </label>
                    <label className={styles.stickerSizeLabel}>
                      <span>세로</span>
                      <input
                        type="text"
                        value={item.height ?? ''}
                        onChange={e => updateStickerItem(i, 'height', e.target.value)}
                        className={styles.stickerSizeInput}
                      />
                    </label>
                  </div>
                </td>
                <td className={styles.stickerQtyCell}>
                  <input
                    type="number"
                    min={0}
                    value={item.quantity || ''}
                    onChange={e => updateStickerItem(i, 'quantity', Number(e.target.value) || 0)}
                    className={styles.stickerQtyInput}
                  />
                </td>
                <td>
                  <input
                    type="text"
                    placeholder="주문 상세"
                    value={item.memo ?? ''}
                    onChange={e => updateStickerItem(i, 'memo', e.target.value)}
                    className={styles.tableMemoInputSticker}
                  />
                </td>
                <td>
                  <button type="button" className={styles.rowDeleteBtn} onClick={() => removeStickerItem(i)}>삭제</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <button type="button" className={styles.addRowBtn} onClick={addStickerItem}>+ 수량 추가</button>
        <button type="button" className={styles.addItemBtn} onClick={clearCurrentProductAndGoMain}>주문품목 추가 하기</button>
        <button type="button" className={`${styles.nextBtn} ${styles.nextBtnRed}`} onClick={goSummary}>다음으로</button>
      </div>
    )
  }

  if (screen === 'dtf') {
    return (
      <div className={`${styles.wrapper} ${styles.wrapperWide} ${styles.wrapperWithFixed}`}>
        <div className={styles.fixedHeader}>
          <button type="button" className={styles.backBtn} onClick={goMain}>← 메인화면</button>
          <button type="button" className={styles.backBtn} onClick={openStockScreen}>재고 보기</button>
        </div>
        <div className={styles.screenHeader}>
          <h1 className={styles.screenTitle}>DTF</h1>
        </div>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>사이즈</th>
              <th>수량</th>
              <th>메모</th>
              <th>삭제</th>
            </tr>
          </thead>
          <tbody>
            {dtfItems.map((item, i) => (
              <tr key={i}>
                <td>
                  <input
                    type="text"
                    value={item.size}
                    onChange={e => updateDtfItem(i, 'size', e.target.value)}
                    placeholder="사이즈"
                  />
                </td>
                <td>
                  <input
                    type="number"
                    min={0}
                    value={item.quantity || ''}
                    onChange={e => updateDtfItem(i, 'quantity', Number(e.target.value) || 0)}
                  />
                </td>
                <td>
                  <input
                    type="text"
                    placeholder="주문 상세"
                    value={item.memo ?? ''}
                    onChange={e => updateDtfItem(i, 'memo', e.target.value)}
                    className={styles.tableMemoInput}
                  />
                </td>
                <td>
                  <button type="button" className={styles.rowDeleteBtn} onClick={() => removeDtfItem(i)}>삭제</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <button type="button" className={styles.addRowBtn} onClick={addDtfItem}>+ 수량 추가</button>
        <button type="button" className={styles.addItemBtn} onClick={clearCurrentProductAndGoMain}>주문품목 추가 하기</button>
        <button type="button" className={`${styles.nextBtn} ${styles.nextBtnRed}`} onClick={goSummary}>다음으로</button>
      </div>
    )
  }

  if (screen === 'uv') {
    return (
      <div className={`${styles.wrapper} ${styles.wrapperWide} ${styles.wrapperWithFixed}`}>
        <div className={styles.fixedHeader}>
          <button type="button" className={styles.backBtn} onClick={goMain}>← 메인화면</button>
          <button type="button" className={styles.backBtn} onClick={openStockScreen}>재고 보기</button>
        </div>
        <div className={styles.screenHeader}>
          <h1 className={styles.screenTitle}>UV출력물</h1>
        </div>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>사이즈</th>
              <th>수량</th>
              <th>메모</th>
              <th>삭제</th>
            </tr>
          </thead>
          <tbody>
            {uvItems.map((item, i) => (
              <tr key={i}>
                <td>
                  <input
                    type="text"
                    value={item.size}
                    onChange={e => updateUvItem(i, 'size', e.target.value)}
                    placeholder="사이즈"
                  />
                </td>
                <td>
                  <input
                    type="number"
                    min={0}
                    value={item.quantity || ''}
                    onChange={e => updateUvItem(i, 'quantity', Number(e.target.value) || 0)}
                  />
                </td>
                <td>
                  <input
                    type="text"
                    placeholder="주문 상세"
                    value={item.memo ?? ''}
                    onChange={e => updateUvItem(i, 'memo', e.target.value)}
                    className={styles.tableMemoInput}
                  />
                </td>
                <td>
                  <button type="button" className={styles.rowDeleteBtn} onClick={() => removeUvItem(i)}>삭제</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <button type="button" className={styles.addRowBtn} onClick={addUvItem}>+ 수량 추가</button>
        <button type="button" className={styles.addItemBtn} onClick={clearCurrentProductAndGoMain}>주문품목 추가 하기</button>
        <button type="button" className={`${styles.nextBtn} ${styles.nextBtnRed}`} onClick={goSummary}>다음으로</button>
      </div>
    )
  }

  if (screen === 'expense') {
    return (
      <div className={`${styles.wrapper} ${styles.wrapperWide} ${styles.wrapperWithFixed}`}>
        <div className={styles.fixedHeader}>
          <button type="button" className={styles.backBtn} onClick={goMain}>← 메인화면</button>
          <button type="button" className={styles.backBtn} onClick={openStockScreen}>재고 보기</button>
        </div>
        <div className={styles.screenHeader}>
          <h1 className={styles.screenTitle}>지출</h1>
        </div>
        <p className={styles.hint}>할일 목록에는 들어가지 않습니다. 월별 가계부에 마이너스 금액으로 남습니다.</p>
        {formError ? <p className={styles.ledgerPwError}>{formError}</p> : null}
        <label className={styles.labelBlockSummary}>
          <span className={styles.summaryLabel}>내용</span>
          <textarea
            value={expenseContent}
            onChange={e => setExpenseContent(e.target.value)}
            placeholder="어디에 썼는지 적어 주세요."
            rows={4}
          />
        </label>
        <label className={styles.labelBlockSummary}>
          <span className={styles.summaryLabel}>금액</span>
          <input
            type="text"
            inputMode="numeric"
            className={styles.input}
            value={expenseAmount ? Number(expenseAmount).toLocaleString('ko-KR') : ''}
            onChange={e => setExpenseAmount(e.target.value.replace(/[^\d]/g, ''))}
            placeholder="숫자만 입력"
          />
        </label>
        <button type="button" className={`${styles.nextBtn} ${styles.nextBtnRed}`} onClick={() => void saveExpense()} disabled={savingOrder}>
          {savingOrder ? '저장 중' : '가계부에 기록'}
        </button>
      </div>
    )
  }

  if (screen === 'cardbanner') {
    return (
      <div className={`${styles.wrapper} ${styles.wrapperWide} ${styles.wrapperWithFixed}`}>
        <div className={styles.fixedHeader}>
          <button type="button" className={styles.backBtn} onClick={goMain}>← 메인화면</button>
          <button type="button" className={styles.backBtn} onClick={openStockScreen}>재고 보기</button>
        </div>
        <div className={styles.screenHeader}>
          <h1 className={styles.screenTitle}>{orderType ? ORDER_TYPE_LABELS[orderType] : '명함·배너'}</h1>
        </div>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>사이즈</th>
              <th>수량</th>
              <th>메모</th>
              <th>삭제</th>
            </tr>
          </thead>
          <tbody>
            {cardBannerItems.map((item, i) => (
              <tr key={i}>
                <td>
                  <input
                    type="text"
                    value={item.size}
                    onChange={e => updateCardBannerItem(i, 'size', e.target.value)}
                    placeholder="사이즈"
                  />
                </td>
                <td>
                  <input
                    type="number"
                    min={0}
                    value={item.quantity || ''}
                    onChange={e => updateCardBannerItem(i, 'quantity', Number(e.target.value) || 0)}
                  />
                </td>
                <td>
                  <input
                    type="text"
                    placeholder="주문 상세"
                    value={item.memo ?? ''}
                    onChange={e => updateCardBannerItem(i, 'memo', e.target.value)}
                    className={styles.tableMemoInput}
                  />
                </td>
                <td>
                  <button type="button" className={styles.rowDeleteBtn} onClick={() => removeCardBannerItem(i)}>삭제</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <button type="button" className={styles.addRowBtn} onClick={addCardBannerItem}>+ 수량 추가</button>
        <button type="button" className={styles.addItemBtn} onClick={clearCurrentProductAndGoMain}>주문품목 추가 하기</button>
        <button type="button" className={`${styles.nextBtn} ${styles.nextBtnRed}`} onClick={goSummary}>다음으로</button>
      </div>
    )
  }

  if (screen === 'tshirt') {
    return (
      <div className={`${styles.wrapper} ${styles.wrapperWide} ${styles.wrapperWithFixed}`}>
        <div className={styles.fixedHeader}>
          <button type="button" className={styles.backBtn} onClick={goMain}>← 메인화면</button>
          <button type="button" className={styles.backBtn} onClick={openStockScreen}>재고 보기</button>
        </div>
        <div className={styles.screenHeader}>
          <h1 className={styles.screenTitle}>티셔츠</h1>
        </div>

        <div className={styles.tshirtSection}>
          <span className={styles.sizeLabel}>디자인 등록</span>
          <input type="file" accept="image/*" multiple onChange={handleTshirtDesignUpload} className={styles.fileInput} />
          {imageNotice ? <p className={styles.ledgerPwError}>{imageNotice}</p> : null}
          {tshirtItem.designImages.length > 0 && (
            <div className={styles.imagePreview}>
              {tshirtItem.designImages.map((src, i) => (
                <img key={i} src={src} alt={`디자인 ${i + 1}`} className={styles.thumb} />
              ))}
            </div>
          )}
        </div>

        <div className={styles.tshirtSection}>
          <span className={styles.sizeLabel}>티셔츠 종류</span>
          <select
            className={styles.select}
            value={tshirtItem.shirtType}
            onChange={e => setTshirtItem(prev => ({ ...prev, shirtType: e.target.value }))}
          >
            <option value="">선택</option>
            {TSHIRT_TYPES.map(t => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
          {tshirtItem.shirtType === '그외' && (
            <input
              type="text"
              placeholder="직접 입력"
              value={tshirtItem.shirtTypeOther}
              onChange={e => setTshirtItem(prev => ({ ...prev, shirtTypeOther: e.target.value }))}
              className={styles.tshirtOtherInput}
            />
          )}
        </div>

        <div className={styles.tshirtSection}>
          <span className={styles.sizeLabel}>티셔츠 색상</span>
          <select
            className={styles.select}
            value={tshirtItem.color}
            onChange={e => setTshirtItem(prev => ({ ...prev, color: e.target.value }))}
          >
            <option value="">선택</option>
            {TSHIRT_COLORS.map(c => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
          {tshirtItem.color === '그외' && (
            <input
              type="text"
              placeholder="직접 입력"
              value={tshirtItem.colorOther}
              onChange={e => setTshirtItem(prev => ({ ...prev, colorOther: e.target.value }))}
              className={styles.tshirtOtherInput}
            />
          )}
        </div>

        <TshirtSizeFields item={tshirtItem} editing={!!editingOrderId} onChange={setTshirtItem} />

        <label className={styles.tshirtMemoLabel}>
          <span>메모</span>
          <input
            type="text"
            placeholder="주문 상세 내용"
            value={tshirtItem.memo ?? ''}
            onChange={e => setTshirtItem(prev => ({ ...prev, memo: e.target.value }))}
            className={styles.tshirtMemoInput}
          />
        </label>
        <button type="button" className={styles.addItemBtn} onClick={clearCurrentProductAndGoMain}>주문품목 추가 하기</button>
        <button type="button" className={`${styles.nextBtn} ${styles.nextBtnRed}`} onClick={goSummary}>다음으로</button>
      </div>
    )
  }

  const hasBlocksOrType = orderBlocks.length > 0 || orderType !== null
  const hasTshirt = orderType === 'tshirt' || orderBlocks.some(b => b.orderType === 'tshirt')
  // 품목이 없을 때(발주서 생성 직후 등)에도 정리 화면 유지 → summary A 표시
  const isSummaryA = screen === 'summary' && (!hasBlocksOrType || !hasTshirt)
  const isSummaryB = screen === 'summary' && hasBlocksOrType && hasTshirt

  if (screen === 'summary' && isSummaryA) {
    return (
      <div className={`${styles.wrapper} ${styles.wrapperWide} ${styles.wrapperWithFixed}`}>
        {proofLayer}
        <div className={styles.fixedHeader}>
          <button type="button" className={styles.backBtn} onClick={() => setScreen(orderType === 'businesscard' || orderType === 'banner' ? 'cardbanner' : (orderType ?? 'main'))}>
            ← 이전
          </button>
          <button type="button" className={styles.backBtn} onClick={openStockScreen}>재고 보기</button>
        </div>

        {dueDateEditor}
        {checkFields}

        <label className={styles.labelBlockSummary}>
          <span className={styles.summaryLabel}>추가 지시 사항</span>
          <textarea
            value={memo}
            onChange={e => setMemo(e.target.value)}
            placeholder="추가 지시 사항을 입력하세요."
            rows={4}
          />
        </label>

        <div className={styles.labelBlockSummary}>
          <span className={styles.summaryLabel}>견적 금액</span>
          <input
            type="text"
            inputMode="numeric"
            className={styles.input}
            value={quoteAmountInput ? Number(quoteAmountInput).toLocaleString('ko-KR') : ''}
            onChange={e => {
              setAmountTouched(true)
              setQuoteAmountInput(e.target.value.replace(/[^\d]/g, ''))
            }}
            placeholder="숫자만 입력"
          />
          <span className={styles.hint}>발주서 인쇄에는 금액이 나오지 않습니다.</span>
          {editingOrderId ? (
            <span className={styles.hint}>금액이나 입금을 바꾸지 않으면 가계부에 있는 값이 유지됩니다.</span>
          ) : null}
          <label className={styles.radioLabel}>
            <input type="checkbox" checked={paidNow} onChange={e => { setPaidTouched(true); setPaidNow(e.target.checked) }} />
            <span>입금 완료</span>
          </label>
        </div>

        <pre className={styles.orderPreview}>{formatOrderText({
          ordererName,
          orderChannel,
          deliveryDate,
          deliveryDateOther,
          memo,
          orderBlocks,
          writtenAt: editingDateKey ? (dateFromKey(editingDateKey) ?? undefined) : undefined,
          dueDate: keptDueKey || undefined,
          taxInvoice,
          quick,
          parcel,
          visitPickup,
          asOf: editingOrderId ? new Date() : undefined,
        })}</pre>
        {formError ? <p className={styles.generateError}>{formError}</p> : null}

        <div className={styles.summaryBtnRow}>
          <button type="button" className={`${styles.generateBtn} ${styles.generateBtnRed}`} onClick={() => void generateOrder()} disabled={savingOrder}>
            {savingOrder ? '저장 중' : editingOrderId ? '수정 내용 저장' : '발주서 생성'}
          </button>
        </div>
        {listAddMessage ? <p className={styles.listAddMessage}>{listAddMessage}</p> : null}

        <OrderQueues
          orders={orderList}
          selectedIds={selectedOrderIds}
          expandedId={expandedOrderId}
          editingId={editingOrderId}
          saveNotice={saveNotice}
          printNotice={printNotice}
          allSelected={allSelected}
          onToggleSelected={toggleSelected}
          onToggleExpanded={id => setExpandedOrderId(prev => (prev === id ? null : id))}
          onProof={setProofItem}
          onEdit={startEditOrder}
          onComplete={completeOrder}
          onDelete={removeOrderFromList}
          onToggleSelectAll={toggleSelectAll}
          onPrint={openPrintView}
          onClear={clearOrderList}
          onMove={moveOrderInLists}
          lists={orderLists}
          checks={inventory.requests}
          onSaveCheck={saveCheck}
          onOpenStock={openStock}
        />
      </div>
    )
  }

  if (screen === 'summary' && isSummaryB) {
    return (
      <div className={`${styles.wrapper} ${styles.wrapperWide} ${styles.wrapperWithFixed}`}>
        {proofLayer}
        <div className={styles.fixedHeader}>
          <button type="button" className={styles.backBtn} onClick={() => setScreen('tshirt')}>
            ← 이전
          </button>
          <button type="button" className={styles.backBtn} onClick={openStockScreen}>재고 보기</button>
        </div>

        {dueDateEditor}
        {checkFields}

        <label className={styles.labelBlockSummary}>
          <span className={styles.summaryLabel}>추가 지시 사항</span>
          <textarea
            value={memo}
            onChange={e => setMemo(e.target.value)}
            placeholder="추가 지시 사항을 입력하세요."
            rows={4}
          />
        </label>

        <div className={styles.labelBlockSummary}>
          <span className={styles.summaryLabel}>견적 금액</span>
          <input
            type="text"
            inputMode="numeric"
            className={styles.input}
            value={quoteAmountInput ? Number(quoteAmountInput).toLocaleString('ko-KR') : ''}
            onChange={e => {
              setAmountTouched(true)
              setQuoteAmountInput(e.target.value.replace(/[^\d]/g, ''))
            }}
            placeholder="숫자만 입력"
          />
          <span className={styles.hint}>발주서 인쇄에는 금액이 나오지 않습니다.</span>
          {editingOrderId ? (
            <span className={styles.hint}>금액이나 입금을 바꾸지 않으면 가계부에 있는 값이 유지됩니다.</span>
          ) : null}
          <label className={styles.radioLabel}>
            <input type="checkbox" checked={paidNow} onChange={e => { setPaidTouched(true); setPaidNow(e.target.checked) }} />
            <span>입금 완료</span>
          </label>
        </div>

        <pre className={styles.orderPreview}>{formatOrderText({
          ordererName,
          orderChannel,
          deliveryDate,
          deliveryDateOther,
          memo,
          orderBlocks,
          writtenAt: editingDateKey ? (dateFromKey(editingDateKey) ?? undefined) : undefined,
          dueDate: keptDueKey || undefined,
          taxInvoice,
          quick,
          parcel,
          visitPickup,
          asOf: editingOrderId ? new Date() : undefined,
        })}</pre>
        {formError ? <p className={styles.generateError}>{formError}</p> : null}

        <div className={styles.summaryBtnRow}>
          <button type="button" className={`${styles.generateBtn} ${styles.generateBtnRed}`} onClick={() => void generateOrder()} disabled={savingOrder}>
            {savingOrder ? '저장 중' : editingOrderId ? '수정 내용 저장' : '발주서 생성'}
          </button>
        </div>
        {listAddMessage ? <p className={styles.listAddMessage}>{listAddMessage}</p> : null}

        <OrderQueues
          orders={orderList}
          selectedIds={selectedOrderIds}
          expandedId={expandedOrderId}
          editingId={editingOrderId}
          saveNotice={saveNotice}
          printNotice={printNotice}
          allSelected={allSelected}
          onToggleSelected={toggleSelected}
          onToggleExpanded={id => setExpandedOrderId(prev => (prev === id ? null : id))}
          onProof={setProofItem}
          onEdit={startEditOrder}
          onComplete={completeOrder}
          onDelete={removeOrderFromList}
          onToggleSelectAll={toggleSelectAll}
          onPrint={openPrintView}
          onClear={clearOrderList}
          onMove={moveOrderInLists}
          lists={orderLists}
          checks={inventory.requests}
          onSaveCheck={saveCheck}
          onOpenStock={openStock}
        />
      </div>
    )
  }

  if (screen === 'summary' && !isSummaryA && !isSummaryB) {
    return (
      <div className={`${styles.wrapper} ${styles.wrapperWide} ${styles.wrapperWithFixed}`}>
        <div className={styles.fixedHeader}>
          <button type="button" className={styles.backBtn} onClick={goMain}>← 메인화면</button>
          <button type="button" className={styles.backBtn} onClick={openStockScreen}>재고 보기</button>
        </div>
        <p className={styles.instruction}>주문 제품을 선택한 후 발주서로 정리하기를 이용해 주세요.</p>
      </div>
    )
  }

  return null
}

export default App
