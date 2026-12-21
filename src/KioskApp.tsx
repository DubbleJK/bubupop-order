import { useEffect, useMemo, useRef, useState } from 'react'
import { boardItemLines, dateFromKey, dateKeyFromDate, scheduledDueDay, type BoardItemLine } from './lib/orderFormat'
import { groupByLane, laneIdsFor, laneKey, listTone, moveOrder, withBuiltinLists, type OrderListDef } from './lib/orderLanes'
import { loadOrderLists } from './lib/orderLists'
import { fetchOpenOrders, getDateKey, updateOrder } from './lib/orderSync'
import { holdKioskSession, isShopSessionOpen, lockShopSession, matchesShopPin, resumeShopByIp, shopPinMessage, shopSessionLive, touchShopSession } from './lib/shopPin'
import {
  KIDS_SIZES,
  STOCK_FILTERS,
  adultSizes,
  adjustTshirtStock,
  loadTshirtStock,
  orderNeed,
  setTshirtStock,
  stockTone,
  type TshirtColor,
  type TshirtKind,
  type TshirtStockRow,
} from './lib/tshirtStock'
import type { OrderListItem } from './types'
import './kiosk.css'

type Tab = 'board' | 'stock'
type BoardLens = 'today' | 'tomorrow' | 'all'

interface LaneInfo {
  id: string
  name: string
  tone: string
}

function placeVisible(
  orders: OrderListItem[],
  laneId: string,
  visible: OrderListItem[],
  fromIndex: number,
  toIndex: number,
): OrderListItem[] | null {
  if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0) return null
  const nextVisible = visible.slice()
  const [moved] = nextVisible.splice(fromIndex, 1)
  if (!moved) return null
  nextVisible.splice(Math.min(toIndex, nextVisible.length), 0, moved)
  const laneItems = groupByLane(orders, [laneId])[laneId] ?? []
  const visibleIds = new Set(visible.map(item => item.id))
  const queue = [...nextVisible]
  const rebuilt = laneItems.map(item => (visibleIds.has(item.id) ? queue.shift() ?? item : item))
  const ranked = new Map(rebuilt.map((item, rank) => [item.id, { ...item, listLane: laneId, listRank: rank }]))
  return orders.map(item => ranked.get(item.id) ?? item)
}

function laneCatalog(lists: OrderListDef[], items: OrderListItem[]): LaneInfo[] {
  const defs = withBuiltinLists(lists)
  return laneIdsFor(items, defs).map(id => {
    const found = defs.find(list => list.id === id)
    return { id, name: found?.name || '목록', tone: listTone(found ?? { id }) }
  })
}

function itemLines(item: OrderListItem): { rows: BoardItemLine[]; note: string } {
  const written = item.dateKey ? dateFromKey(item.dateKey) ?? undefined : undefined
  return boardItemLines({
    ordererName: item.ordererName,
    orderChannel: item.orderChannel,
    deliveryDate: item.deliveryDate,
    deliveryDateOther: item.deliveryDateOther,
    memo: item.memo,
    orderBlocks: item.orderBlocks ?? [],
    writtenAt: written,
    dueDate: item.dueDate,
    taxInvoice: item.taxInvoice,
    quick: item.quick,
    parcel: item.parcel,
    visitPickup: item.visitPickup,
  }, item.fullText)
}

function briefRow(row: BoardItemLine): string {
  const spec = row.spec
    .replace(/종류\s*/g, '')
    .replace(/색상\s*/g, '')
    .replace(/사이즈\s*/g, '')
    .replace(/미입력/g, '')
    .replace(/재질/g, '')
    .replace(/\s*·\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const sized = /\d/.test(spec)
  const qty = !sized && row.quantity && row.quantity !== '미입력' ? ` ${row.quantity}` : ''
  return `${row.category} ${spec}${qty}`.trim()
}

function ProofThumb({ src }: { src: string }) {
  const [broken, setBroken] = useState(false)
  if (broken) return <span className="kioskThumb kioskThumbIcon" aria-hidden="true">📷</span>
  return <img className="kioskThumb" src={src} alt="" onError={() => setBroken(true)} />
}

function proofImages(item: OrderListItem): string[] {
  const nested = (item.orderBlocks ?? []).flatMap(block => block.tshirtItem?.designImages ?? [])
  return [...new Set([...(item.designImages ?? []), ...nested].filter(Boolean))]
}

function dayKey(date: Date): string {
  return dateKeyFromDate(date)
}

function shipKey(item: OrderListItem): string {
  const due = scheduledDueDay(item)
  return due ? dayKey(due) : ''
}

function methodMarks(item: OrderListItem): { label: string; tone: string }[] {
  const label = item.deliveryLabel || ''
  const marks: { label: string; tone: string }[] = []
  if (item.parcel || label.includes('택배')) marks.push({ label: '택배', tone: 'parcel' })
  if (item.visitPickup || label.includes('방문')) marks.push({ label: '방문', tone: 'visit' })
  if (item.quick || label.includes('퀵')) marks.push({ label: '퀵', tone: 'quick' })
  return marks
}

function ShirtIcon({ color }: { color: TshirtColor }) {
  return (
    <svg className="kioskShirt" viewBox="0 0 24 24" aria-hidden="true" data-color={color}>
      <path d="M8 5.5 4.5 7.2 3 11l3 1.2V19h12v-6.8L21 11l-1.5-3.8L16 5.5 14.2 7.4a3.2 3.2 0 0 1-4.4 0Z" />
    </svg>
  )
}

function stockLabel(row: TshirtStockRow): string {
  return STOCK_FILTERS.find(item => item.kind === row.kind && item.color === row.color)?.short || row.kind
}

function methodOf(item: OrderListItem): string {
  const marks = methodMarks(item).map(mark => mark.label)
  if (marks.length) return marks.join(' · ')
  return item.deliveryLabel.trim() || '수령 미입력'
}

function OrderDialog({
  item,
  today,
  tomorrow,
  lanes,
  moving,
  onMove,
  onClose,
  onDone,
}: {
  item: OrderListItem
  today: string
  tomorrow: string
  lanes: LaneInfo[]
  moving: boolean
  onMove: (laneId: string) => void
  onClose: () => void
  onDone: () => void
}) {
  const key = shipKey(item)
  const when = !key ? '날짜 없음' : key <= today ? '오늘' : key === tomorrow ? '내일' : `${Number(key.slice(5, 7))}/${Number(key.slice(8, 10))}`
  const detail = itemLines(item)
  const images = proofImages(item)
  const current = laneKey(item)
  return (
    <div className="kioskModalBack">
      <div className="kioskModal" role="dialog" aria-modal="true" aria-label="주문 상세" onClick={event => event.stopPropagation()}>
        <div className="kioskModalBody">
          <h2>{item.ordererName || '(주문자 없음)'}</h2>
          <p className="kioskModalMeta">채널 {item.orderChannel.trim() || '미입력'}</p>
          <p className="kioskModalMeta">{when} · {methodOf(item)}</p>
          {detail.rows.length === 0 ? <p className="kioskModalLine">품목 없음</p> : null}
          {detail.rows.map((row, index) => (
            <div key={`${row.category}-${index}`} className="kioskModalItem">
              <strong>[{row.category}] {row.spec}</strong>
              {row.quantity && row.quantity !== '미입력' ? <span>수량 {row.quantity}</span> : null}
              {row.memo ? <span>{row.memo}</span> : null}
            </div>
          ))}
          {detail.note ? <p className="kioskModalNote">{detail.note}</p> : null}
          {images.map((src, index) => (
            <img key={index} className="kioskModalImage" src={src} alt={`시안 ${index + 1}`} />
          ))}
        </div>
        <div className="kioskMove">
          <p>그룹 이동</p>
          <div className="kioskMoveChips">
            {lanes.map(lane => (
              <button
                key={lane.id}
                type="button"
                className="kioskGroup"
                data-tone={lane.tone}
                data-on={lane.id === current ? '1' : undefined}
                disabled={moving || lane.id === current}
                onClick={() => onMove(lane.id)}
              >
                {lane.name}
              </button>
            ))}
          </div>
        </div>
        <div className="kioskModalActions">
          <button type="button" className="kioskClose" onClick={onClose}>닫기</button>
          <button type="button" className="kioskDone" disabled={moving} onClick={onDone}>완료</button>
        </div>
      </div>
    </div>
  )
}

export function KioskApp() {
  const [open, setOpen] = useState(() => isShopSessionOpen())
  const [pin, setPin] = useState('')
  const [pinError, setPinError] = useState('')
  const [checking, setChecking] = useState(false)
  const [tab, setTab] = useState<Tab>('board')
  const [orders, setOrders] = useState<OrderListItem[]>([])
  const [lists, setLists] = useState<OrderListDef[]>([])
  const [boardNote, setBoardNote] = useState('')
  const [moving, setMoving] = useState(false)
  const [dragId, setDragId] = useState('')
  const [dragOver, setDragOver] = useState<{ lane: string; index: number } | null>(null)
  const dragRef = useRef<{ lane: string; items: OrderListItem[]; from: number } | null>(null)
  const dragOverRef = useRef<{ lane: string; index: number } | null>(null)
  const [rows, setRows] = useState<TshirtStockRow[]>([])
  const [stockNote, setStockNote] = useState('')
  const [filter, setFilter] = useState<{ kind: TshirtKind; color: TshirtColor }>(STOCK_FILTERS[0])
  const [busyId, setBusyId] = useState('')
  const [lens, setLens] = useState<BoardLens>('all')
  const [laneFilter, setLaneFilter] = useState('all')
  const [picked, setPicked] = useState<OrderListItem | null>(null)
  const [qtyEdit, setQtyEdit] = useState<{ size: string; value: string } | null>(null)
  const [needOpen, setNeedOpen] = useState(false)
  const busyRef = useRef('')
  const [refreshing, setRefreshing] = useState(false)
  const loadGen = useRef(0)
  const stockGen = useRef(0)
  const movingRef = useRef(false)
  movingRef.current = moving

  useEffect(() => {
    document.documentElement.dataset.kiosk = '1'
    let lock: { release?: () => Promise<void> } | null = null
    const wake = navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<{ release?: () => Promise<void> }> } }
    const holdWake = () => {
      if (!wake.wakeLock) return
      void wake.wakeLock.request('screen').then(next => {
        lock = next
      }).catch(() => {
        lock = null
      })
    }
    holdWake()
    const onVisible = () => {
      if (document.visibilityState === 'visible') holdWake()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      delete document.documentElement.dataset.kiosk
      document.removeEventListener('visibilitychange', onVisible)
      void lock?.release?.()
    }
  }, [])

  useEffect(() => {
    if (open) return
    let cancel = false
    void resumeShopByIp().then(ok => {
      if (cancel || !ok) return
      setOpen(true)
      void holdKioskSession()
    })
    return () => {
      cancel = true
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const timer = window.setInterval(() => {
      void holdKioskSession()
      void touchShopSession()
    }, 60 * 60 * 1000)
    void holdKioskSession()
    void touchShopSession()
    return () => window.clearInterval(timer)
  }, [open])

  const loadBoard = (manual = false) => {
    if (dragRef.current || movingRef.current) return
    const gen = ++loadGen.current
    if (manual) setRefreshing(true)
    void Promise.all([loadOrderLists(), fetchOpenOrders()]).then(([loaded, result]) => {
      if (gen !== loadGen.current) return
      setLists(withBuiltinLists(loaded))
      if (result.error) setBoardNote('주문을 다시 불러오지 못했습니다.')
      else {
        setBoardNote('')
        setOrders(result.orders)
      }
    }).finally(() => {
      if (manual) setRefreshing(false)
    })
  }

  const loadStock = (manual = false) => {
    if (busyRef.current) return
    const gen = ++stockGen.current
    if (manual) setRefreshing(true)
    void loadTshirtStock().then(result => {
      if (gen !== stockGen.current) return
      setRows(result.rows)
      setStockNote(result.missing ? '티셔츠 재고 표를 아직 만들지 않았습니다.' : result.error ? '재고를 불러오지 못했습니다.' : '')
    }).finally(() => {
      if (manual) setRefreshing(false)
    })
  }

  const refreshNow = () => {
    if (refreshing) return
    if (tab === 'board') loadBoard(true)
    else loadStock(true)
  }

  useEffect(() => {
    if (!open) return
    let cancel = false
    const check = () => {
      void shopSessionLive().then(live => {
        if (cancel || live) return
        void lockShopSession()
        setOpen(false)
        setPinError('로그인이 만료되었습니다. 다시 들어가 주세요.')
      })
    }
    check()
    const timer = window.setInterval(check, 60000)
    return () => {
      cancel = true
      window.clearInterval(timer)
    }
  }, [open])

  useEffect(() => {
    if (!open || tab !== 'board') return
    loadBoard()
    const timer = window.setInterval(() => loadBoard(), 8000)
    return () => {
      loadGen.current += 1
      window.clearInterval(timer)
    }
  }, [open, tab])

  useEffect(() => {
    if (!open) return
    loadStock()
    const timer = window.setInterval(() => loadStock(), 8000)
    return () => {
      stockGen.current += 1
      window.clearInterval(timer)
    }
  }, [open])

  useEffect(() => {
    if (!open || tab !== 'stock') return
    let timer = window.setTimeout(() => setTab('board'), 60000)
    const poke = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setTab('board'), 60000)
    }
    window.addEventListener('pointerdown', poke)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('pointerdown', poke)
    }
  }, [open, tab])

  const today = dayKey(new Date())
  const tomorrowDate = new Date()
  tomorrowDate.setDate(tomorrowDate.getDate() + 1)
  const tomorrow = dayKey(tomorrowDate)
  const ranked = useMemo(() => {
    return orders.slice().sort((a, b) => {
      const aKey = shipKey(a)
      const bKey = shipKey(b)
      const aUrgent = aKey !== '' && aKey <= today
      const bUrgent = bKey !== '' && bKey <= today
      if (aUrgent !== bUrgent) return aUrgent ? -1 : 1
      if (aKey !== bKey) return aKey < bKey ? -1 : 1
      return (a.ordererName || '').localeCompare(b.ordererName || '', 'ko')
    })
  }, [orders, today])
  const todayCount = orders.filter(item => {
    const key = shipKey(item)
    return key !== '' && key <= today
  }).length
  const tomorrowCount = orders.filter(item => shipKey(item) === tomorrow).length
  const visible = ranked.filter(item => {
    const key = shipKey(item)
    if (lens === 'today') return key !== '' && key <= today
    if (lens === 'tomorrow') return key === tomorrow
    return true
  })
  const lanes = useMemo(() => laneCatalog(lists, orders), [lists, orders])
  const sections = useMemo(() => {
    const groups = groupByLane(visible, lanes.map(lane => lane.id))
    return lanes
      .map(lane => ({ ...lane, items: groups[lane.id] ?? [] }))
      .filter(section => section.items.length > 0)
      .filter(section => laneFilter === 'all' || section.id === laneFilter)
  }, [lanes, visible, laneFilter])

  const moveGroup = async (laneId: string) => {
    if (!picked || moving) return
    if (laneKey(picked) === laneId) return
    const prev = orders
    const next = moveOrder(prev, picked.id, laneId, 100000, lists)
    if (!next) return
    loadGen.current += 1
    setMoving(true)
    setBoardNote('')
    setOrders(next)
    setPicked(null)
    const changed = next.filter(item => {
      const before = prev.find(order => order.id === item.id)
      return !!before && (before.listLane !== item.listLane || before.listRank !== item.listRank)
    })
    const results = await Promise.all(changed.map(item => updateOrder(item, { includeMoney: false })))
    setMoving(false)
    if (results.some(ok => !ok)) {
      setOrders(prev)
      setBoardNote('그룹 이동을 저장하지 못했습니다.')
    }
  }

  const saveLaneRanks = async (prev: OrderListItem[], next: OrderListItem[]) => {
    loadGen.current += 1
    setMoving(true)
    setBoardNote('')
    setOrders(next)
    const changed = next.filter(item => {
      const before = prev.find(order => order.id === item.id)
      return !!before && (before.listLane !== item.listLane || before.listRank !== item.listRank)
    })
    const results = await Promise.all(changed.map(item => updateOrder(item, { includeMoney: false })))
    setMoving(false)
    if (results.some(ok => !ok)) {
      setOrders(prev)
      setBoardNote('순서를 저장하지 못했습니다.')
    }
  }

  const startKioskDrag = (event: React.PointerEvent<HTMLButtonElement>, lane: string, items: OrderListItem[], from: number) => {
    if (moving) return
    event.preventDefault()
    event.stopPropagation()
    dragRef.current = { lane, items, from }
    dragOverRef.current = { lane, index: from }
    setDragId(items[from]?.id || '')
    setDragOver({ lane, index: from })
    const move = (ev: PointerEvent) => {
      const cards = [...document.querySelectorAll<HTMLElement>(`[data-kiosk-lane="${lane}"] [data-kiosk-card]`)]
      let index = Math.max(0, cards.length - 1)
      for (let i = 0; i < cards.length; i += 1) {
        const rect = cards[i].getBoundingClientRect()
        if (ev.clientY < rect.top + rect.height / 2) {
          index = i
          break
        }
      }
      dragOverRef.current = { lane, index }
      setDragOver({ lane, index })
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      const drag = dragRef.current
      const over = dragOverRef.current
      dragRef.current = null
      dragOverRef.current = null
      setDragId('')
      setDragOver(null)
      if (!drag || !over || over.index === drag.from) return
      const prev = orders
      const next = placeVisible(prev, drag.lane, drag.items, drag.from, over.index)
      if (!next) return
      void saveLaneRanks(prev, next)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }
  const shown = rows.filter(row => row.kind === filter.kind && row.color === filter.color)
  const shortRows = rows
    .filter(row => stockTone(row.qty, row.minQty))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.color.localeCompare(b.color) || a.size.localeCompare(b.size, 'en', { numeric: true }))

  const enter = async () => {
    if (checking) return
    setChecking(true)
    setPinError('')
    const ok = await matchesShopPin(pin)
    setChecking(false)
    if (!ok) {
      setPinError(shopPinMessage() || '비밀번호가 맞지 않습니다.')
      return
    }
    setPin('')
    setOpen(true)
    void holdKioskSession()
  }

  const retrySession = async () => {
    if (checking) return
    setChecking(true)
    setPinError('')
    const ok = await resumeShopByIp()
    setChecking(false)
    if (!ok) {
      setPinError(shopPinMessage() || '남아 있는 로그인이 없습니다. 비밀번호를 입력해 주세요.')
      return
    }
    setOpen(true)
    void holdKioskSession()
  }

  const finishPicked = async () => {
    if (!picked || moving) return
    if (!window.confirm('이 할 일을 완료할까요? 가계부 기록은 남습니다.')) return
    const next = { ...picked, completed: true, completedOn: getDateKey(), completedAt: new Date().toISOString() }
    setMoving(true)
    const ok = await updateOrder(next, { includeMoney: false })
    setMoving(false)
    if (!ok) {
      setBoardNote('완료를 저장하지 못했습니다.')
      return
    }
    setOrders(prev => prev.filter(order => order.id !== next.id))
    setPicked(null)
    setBoardNote('')
  }

  const rememberQty = (size: string, qty: number, minQty: number, targetQty: number) => {
    const id = `${filter.kind}_${filter.color}_${size}`
    setRows(prev => {
      const next = prev.filter(row => row.id !== id)
      const current = prev.find(row => row.id === id)
      next.push({
        id,
        kind: filter.kind,
        color: filter.color,
        size,
        qty,
        minQty: current?.minQty ?? minQty,
        targetQty: current?.targetQty ?? targetQty,
      })
      return next
    })
  }

  const changeQty = async (size: string, delta: number) => {
    const id = `${filter.kind}_${filter.color}_${size}`
    if (busyRef.current) return
    busyRef.current = id
    setBusyId(id)
    const result = await adjustTshirtStock(filter.kind, filter.color, size, delta)
    busyRef.current = ''
    setBusyId('')
    if (result.missing) {
      setStockNote('티셔츠 재고 표를 아직 만들지 않았습니다.')
      return
    }
    if (result.error || result.qty == null) {
      setStockNote(result.error || '재고를 바꾸지 못했습니다.')
      return
    }
    setStockNote('')
    const current = rows.find(row => row.id === id)
    rememberQty(size, result.qty, current?.minQty ?? 2, current?.targetQty ?? 10)
  }

  const commitQty = async () => {
    if (!qtyEdit || busyRef.current) return
    const qty = Math.max(0, Number(qtyEdit.value) || 0)
    const id = `${filter.kind}_${filter.color}_${qtyEdit.size}`
    busyRef.current = id
    setBusyId(id)
    const result = await setTshirtStock(filter.kind, filter.color, qtyEdit.size, qty)
    busyRef.current = ''
    setBusyId('')
    if (result.missing) {
      setStockNote('수량 직접 입력은 재고 표를 갱신한 뒤에 됩니다.')
      return
    }
    if (result.error || result.qty == null) {
      setStockNote(result.error || '재고를 바꾸지 못했습니다.')
      return
    }
    setStockNote('')
    const current = rows.find(row => row.id === id)
    rememberQty(qtyEdit.size, result.qty, current?.minQty ?? 2, current?.targetQty ?? 10)
    setQtyEdit(null)
  }

  if (!open) {
    return (
      <div className="kiosk">
        <form className="kioskGate" onSubmit={event => { event.preventDefault(); void enter() }}>
          <h1>작업실 키오스크</h1>
          <input type="password" value={pin} onChange={event => setPin(event.target.value)} autoFocus aria-label="비밀번호" />
          <button type="submit" disabled={checking}>{checking ? '확인 중' : '들어가기'}</button>
          {pinError ? <p className="kioskError">{pinError}</p> : null}
          <button type="button" className="kioskRetry" disabled={checking} onClick={() => { void retrySession() }}>다시 연결</button>
        </form>
      </div>
    )
  }

  return (
    <div className="kiosk">
      <div className="kioskTop">
        <div className="kioskTabs" role="tablist">
          <button type="button" className={tab === 'board' ? 'kioskTabOn' : 'kioskTab'} onClick={() => setTab('board')}>작업 현황판</button>
          <button type="button" className={tab === 'stock' ? 'kioskTabOn' : 'kioskTab'} onClick={() => setTab('stock')}>티셔츠 재고</button>
        </div>
        <button type="button" className="kioskRefresh" aria-label="새로고침" disabled={refreshing} onClick={refreshNow}>
          <svg viewBox="0 0 24 24" aria-hidden="true" className={refreshing ? 'kioskRefreshSpin' : undefined}>
            <path d="M6.3 8.7A6.6 6.6 0 0 1 17.7 8.7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            <path d="M16.5 9.3L18.7 10.4L18.8 7.9" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M17.7 15.3A6.6 6.6 0 0 1 6.3 15.3" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            <path d="M7.5 14.7L5.3 13.6L5.2 16.1" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      <div className="kioskBody">
        {tab === 'board' ? (
          <>
            <div className="kioskLaneChips" role="tablist" aria-label="목록별 보기">
              <button type="button" className={laneFilter === 'all' ? 'kioskLaneChipOn' : 'kioskLaneChip'} onClick={() => setLaneFilter('all')}>전체</button>
              {lanes.map(lane => (
                <button key={lane.id} type="button" className={laneFilter === lane.id ? 'kioskLaneChipOn' : 'kioskLaneChip'} data-tone={lane.tone} onClick={() => setLaneFilter(lane.id)}>
                  {lane.name}
                </button>
              ))}
            </div>
            <div className="kioskStats">
              <button type="button" className={`kioskStat ${todayCount > 0 ? 'kioskStatHot' : ''} ${lens === 'today' ? 'kioskStatToday' : ''}`} onClick={() => setLens('today')}>
                <span>오늘 출고</span><strong>{todayCount}</strong>
              </button>
              <button type="button" className={`kioskStat ${lens === 'tomorrow' ? 'kioskStatTomorrow' : ''}`} onClick={() => setLens('tomorrow')}>
                <span>내일 출고</span><strong>{tomorrowCount}</strong>
              </button>
              <button type="button" className={`kioskStat ${lens === 'all' ? 'kioskStatAll' : ''}`} onClick={() => setLens('all')}>
                <span>전체 대기</span><strong>{orders.length}</strong>
              </button>
            </div>
            {boardNote ? <p className="kioskNote">{boardNote}</p> : null}
            {visible.length === 0 ? <p className="kioskEmpty">{orders.length === 0 ? '대기 중인 발주서가 없습니다.' : '이 조건의 발주서가 없습니다.'}</p> : null}
            {sections.map(section => (
              <section key={section.id} className="kioskLane" data-tone={section.tone}>
                <header className="kioskLaneHead" data-tone={section.tone}>
                  <i className="kioskLaneDot" aria-hidden="true" />
                  <h2>{section.name}</h2>
                  <em>{section.items.length}</em>
                </header>
                <div className="kioskLaneGrid" data-kiosk-lane={section.id}>
                  {section.items.map((item, index) => {
                    const key = shipKey(item)
                    const isToday = key !== '' && key <= today
                    const when = !key ? '날짜 없음' : isToday ? '오늘' : key === tomorrow ? '내일' : `${Number(key.slice(5, 7))}/${Number(key.slice(8, 10))}`
                    const whenTone = isToday ? 'today' : key === tomorrow ? 'tomorrow' : 'later'
                    const detail = itemLines(item)
                    const summary = detail.rows.map(briefRow).filter(Boolean).join(' / ') || item.orderProduct || '품목 없음'
                    const memoLine = item.memo.trim() || detail.rows.map(row => row.memo.trim()).find(Boolean) || ''
                    const images = proofImages(item)
                    const methods = methodMarks(item)
                    const showDate = whenTone !== 'today'
                    const showSide = showDate || methods.length > 0 || images.length > 0
                    return (
                      <div key={item.id} className="kioskCard" data-today={isToday ? '1' : undefined} data-kiosk-card="" data-dragging={dragId === item.id ? '1' : undefined} data-over={dragOver?.lane === section.id && dragOver.index === index ? '1' : undefined}>
                        <button type="button" className="kioskCardBody" onClick={() => setPicked(item)}>
                          <span className="kioskCardMain">
                            <strong>
                              {isToday ? <em className="kioskTodayMark">오늘</em> : null}
                              {item.ordererName || '(주문자 없음)'}
                            </strong>
                            <span className="kioskCardSum">{summary}</span>
                            {memoLine ? <span className="kioskCardMemo">{memoLine}</span> : null}
                          </span>
                          {showSide ? (
                            <span className="kioskCardSide">
                              {showDate || methods.length > 0 ? (
                                <span className="kioskPills">
                                  {showDate ? <em data-tone={whenTone}>{when}</em> : null}
                                  {methods.map(mark => <em key={mark.label} data-tone={mark.tone}>{mark.label}</em>)}
                                </span>
                              ) : null}
                              {images.length > 0 ? <ProofThumb src={images[0]} /> : null}
                            </span>
                          ) : null}
                        </button>
                        <button
                          type="button"
                          className="kioskHandle"
                          aria-label={`${item.ordererName || '주문'} 순서 바꾸기`}
                          onPointerDown={event => startKioskDrag(event, section.id, section.items, index)}
                        >
                          <svg viewBox="0 0 18 18" aria-hidden="true">
                            <path d="M3 5h12M3 9h12M3 13h12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                          </svg>
                        </button>
                      </div>
                    )
                  })}
                </div>
              </section>
            ))}
            {picked ? (
              <OrderDialog
                item={picked}
                today={today}
                tomorrow={tomorrow}
                lanes={lanes}
                moving={moving}
                onMove={laneId => { void moveGroup(laneId) }}
                onClose={() => setPicked(null)}
                onDone={() => { void finishPicked() }}
              />
            ) : null}
          </>
        ) : (
          <>
            <div className="kioskFilters">
              {STOCK_FILTERS.map(item => (
                <button
                  key={item.label}
                  type="button"
                  className={filter.kind === item.kind && filter.color === item.color ? 'kioskFilterOn' : 'kioskFilter'}
                  onClick={() => setFilter(item)}
                >
                  <ShirtIcon color={item.color} />
                  <span>{item.short}</span>
                </button>
              ))}
            </div>
            {stockNote ? <p className="kioskNote">{stockNote}</p> : null}
            {rows.length > 0 && !rows.some(row => row.size === '4XL' || row.size === 'SS' || row.size === '110') ? (
              <p className="kioskNote">새 사이즈 표가 아직 서버에 없습니다. 수량은 기존 사이즈만 보입니다.</p>
            ) : null}
            {shortRows.length > 0 ? (
              <button type="button" className="kioskNeedBar" onClick={() => setNeedOpen(true)}>
                발주 필요 {shortRows.length}건
              </button>
            ) : null}
            <div className="kioskStockList">
              {[...adultSizes(filter.kind), ...KIDS_SIZES].map(size => {
                const row = shown.find(item => item.size === size)
                const qty = row?.qty
                const tone = row ? stockTone(row.qty, row.minQty) : ''
                return (
                  <div key={size} className="kioskStockRow" data-low={tone || undefined}>
                    <b>{size}</b>
                    <button type="button" disabled={!!busyId || !row} onClick={() => { void changeQty(size, -1) }}>-1</button>
                    <button type="button" className="kioskStockQty" data-low={tone || undefined} disabled={!row} onClick={() => setQtyEdit({ size, value: String(qty ?? 0) })}>{row ? qty : '—'}</button>
                    <button type="button" disabled={!!busyId || !row} onClick={() => { void changeQty(size, 1) }}>+1</button>
                  </div>
                )
              })}
            </div>
            {qtyEdit ? (
              <div className="kioskModalBack">
                <form className="kioskQtyPad" onSubmit={event => { event.preventDefault(); void commitQty() }}>
                  <h2>{qtyEdit.size} 수량</h2>
                  <input inputMode="numeric" value={qtyEdit.value} onChange={event => setQtyEdit({ ...qtyEdit, value: event.target.value.replace(/[^\d]/g, '') })} aria-label={`${qtyEdit.size} 수량`} autoFocus />
                  <div className="kioskModalActions">
                    <button type="button" className="kioskClose" onClick={() => setQtyEdit(null)}>취소</button>
                    <button type="submit" className="kioskDone" disabled={!!busyId}>저장</button>
                  </div>
                </form>
              </div>
            ) : null}
            {needOpen ? (
              <div className="kioskModalBack">
                <div className="kioskNeedPanel" role="dialog" aria-label="발주 필요">
                  <h2>발주 필요 {shortRows.length}건</h2>
                  <div className="kioskNeedList">
                    {shortRows.map(row => (
                      <button
                        key={row.id}
                        type="button"
                        onClick={() => {
                          setFilter({ kind: row.kind, color: row.color })
                          setNeedOpen(false)
                        }}
                      >
                        <span>{stockLabel(row)} {row.size}</span>
                        <strong>현재 {row.qty}장 · {orderNeed(row)}벌 발주</strong>
                      </button>
                    ))}
                  </div>
                  <button type="button" className="kioskClose" onClick={() => setNeedOpen(false)}>닫기</button>
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}
