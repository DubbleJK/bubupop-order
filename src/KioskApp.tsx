import { useEffect, useMemo, useRef, useState } from 'react'
import { boardItemLines, dateFromKey, dateKeyFromDate, scheduledDueDay, type BoardItemLine } from './lib/orderFormat'
import { groupByLane, laneIdsFor, laneKey, listTone, moveOrder, withBuiltinLists, type OrderListDef } from './lib/orderLanes'
import { loadOrderLists } from './lib/orderLists'
import { generateRecurringTasks } from './lib/recurringTasks'
import { fetchOpenOrders, getDateKey, updateOrder } from './lib/orderSync'
import { holdKioskSession, isShopSessionOpen, lockShopSession, matchesShopPin, resumeShopByIp, shopPinMessage, shopSessionLive, touchShopSession } from './lib/shopPin'
import {
  KIDS_SIZES,
  STOCK_FILTERS,
  adultSizes,
  orderedSizes,
  adjustTshirtStock,
  cancelTshirtOrder,
  defaultTarget,
  loadTshirtStock,
  markTshirtOrdered,
  orderNeed,
  receiveTshirtOrder,
  setTshirtStock,
  setTshirtTarget,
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

function ShirtIcon({ kind, color }: { kind: TshirtKind; color: TshirtColor }) {
  const fill = color === 'black' ? '#1E293B' : '#FFFFFF'
  const edge = color === 'black' ? '#0F172A' : '#CBD5E1'
  const line = color === 'black' ? '#94A3B8' : '#94A3B8'
  const rib = color === 'black' ? '#64748B' : '#CBD5E1'
  return (
    <svg className="kioskShirt" viewBox="0 0 36 36" aria-hidden="true" data-kind={kind} data-color={color}>
      {kind === 'cotton' ? (
        <>
          <path
            d="M12.1 8.1c1.2-1.8 3.1-2.7 5.9-2.7s4.7.9 5.9 2.7l5.6 2.1-2.2 5.4-2.5-.9v14.6H11.2V14.7l-2.5.9-2.2-5.4 5.6-2.1Z"
            fill={fill}
            stroke={edge}
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          <path d="M14.2 8.2c.9 1.8 2.2 2.7 3.8 2.7s2.9-.9 3.8-2.7" fill="none" stroke={rib} strokeWidth="1.5" strokeLinecap="round" />
          <path d="M14.6 9.5c.8 1.2 1.9 1.8 3.4 1.8s2.6-.6 3.4-1.8" fill="none" stroke={line} strokeWidth="0.8" strokeLinecap="round" />
          <path d="M11.4 27.6h13.2" fill="none" stroke={line} strokeWidth="0.9" strokeLinecap="round" />
          <path d="M8.8 14.2 11.2 15" fill="none" stroke={line} strokeWidth="0.8" strokeLinecap="round" />
          <path d="M27.2 14.2 24.8 15" fill="none" stroke={line} strokeWidth="0.8" strokeLinecap="round" />
        </>
      ) : (
        <>
          <path
            d="M12.4 8.4 8.2 10.2 6.4 14.6l3.1 1.1v13.4h17V15.7l3.1-1.1-1.8-4.4-4.2-1.8-1.5 2.1h-6.2l-1.5-2.1Z"
            fill={fill}
            stroke={edge}
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          <path d="M13.4 8.8 16.6 15.4" fill="none" stroke={line} strokeWidth="1" strokeLinecap="round" />
          <path d="M22.6 8.8 19.4 15.4" fill="none" stroke={line} strokeWidth="1" strokeLinecap="round" />
          <path d="M15.1 8.6h5.8l-1.3 2.2h-3.2L15.1 8.6Z" fill={color === 'black' ? '#334155' : '#F8FAFC'} stroke={edge} strokeWidth="0.8" />
          <path d="M11.2 27.4h13.6" fill="none" stroke={line} strokeWidth="0.9" strokeLinecap="round" />
          <circle cx="25.4" cy="25.6" r="4.1" fill="#0EA5A4" />
          <path d="M23.2 25.7c.6-.7 1.1-.7 1.7 0s1.1.7 1.7 0" fill="none" stroke="#fff" strokeWidth="1" strokeLinecap="round" />
          <path d="M23.2 27.1c.6-.7 1.1-.7 1.7 0s1.1.7 1.7 0" fill="none" stroke="#fff" strokeWidth="1" strokeLinecap="round" />
        </>
      )}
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
        <div className="kioskShipActions">
          <button type="button" className="kioskModalClose" onClick={onClose}>닫기</button>
          <button type="button" className="kioskShipDone" disabled={moving} onClick={onDone}>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3.2 8.2 6.4 11.4 12.8 4.6" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span>출고 완료</span>
          </button>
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
  const [laneMenu, setLaneMenu] = useState(false)
  const [picked, setPicked] = useState<OrderListItem | null>(null)
  const [undoShip, setUndoShip] = useState<OrderListItem | null>(null)
  const undoTimer = useRef(0)
  useEffect(() => () => window.clearTimeout(undoTimer.current), [])
  const [qtyEdit, setQtyEdit] = useState<{ size: string; value: string } | null>(null)
  const [needOpen, setNeedOpen] = useState(false)
  const [needQty, setNeedQty] = useState<Record<string, string>>({})
  const [orderAdd, setOrderAdd] = useState('')
  const [otherOpen, setOtherOpen] = useState(false)
  const [otherKind, setOtherKind] = useState<TshirtKind>('cotton')
  const [otherColor, setOtherColor] = useState<TshirtColor>('white')
  const [otherSize, setOtherSize] = useState('XS')
  const [otherQty, setOtherQty] = useState('1')
  const [targetOpen, setTargetOpen] = useState(false)
  const [adultTarget, setAdultTarget] = useState('10')
  const [kidsTarget, setKidsTarget] = useState('5')
  const [targetDraft, setTargetDraft] = useState<Record<string, string>>({})
  const [targetFilter, setTargetFilter] = useState<{ kind: TshirtKind; color: TshirtColor }>(STOCK_FILTERS[0])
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
    void generateRecurringTasks().then(() => Promise.all([loadOrderLists(), fetchOpenOrders()])).then(([loaded, result]) => {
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
  const laneGroups = useMemo(() => groupByLane(visible, lanes.map(lane => lane.id)), [visible, lanes])
  const selectedLane = laneFilter === 'all' ? null : lanes.find(lane => lane.id === laneFilter) ?? null
  const laneTitle = selectedLane?.name || '전체 목록'
  const laneCount = laneFilter === 'all' ? visible.length : laneGroups[laneFilter]?.length ?? 0
  const laneTone = selectedLane?.tone || 'all'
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
  const byStock = (a: TshirtStockRow, b: TshirtStockRow) => a.kind.localeCompare(b.kind) || a.color.localeCompare(b.color) || a.size.localeCompare(b.size, 'en', { numeric: true })
  const orderedRows = rows.filter(row => row.orderedQty > 0).sort(byStock)
  const shortRows = rows
    .filter(row => orderNeed(row) > 0)
    .sort(byStock)
  const actionRows = rows
    .filter(row => orderNeed(row) > 0 || row.orderedQty > 0)
    .sort(byStock)
  const needBar = shortRows.length > 0 && orderedRows.length > 0
    ? `발주 필요 ${shortRows.length}건 · 발주중 ${orderedRows.length}건`
    : shortRows.length > 0
      ? `발주 필요 ${shortRows.length}건`
      : orderedRows.length > 0
        ? `발주중 ${orderedRows.length}건`
        : ''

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
    const next = { ...picked, completed: true, completedOn: getDateKey(), completedAt: new Date().toISOString() }
    setMoving(true)
    const ok = await updateOrder(next, { includeMoney: false })
    setMoving(false)
    if (!ok) {
      setBoardNote('출고 완료를 저장하지 못했습니다.')
      return
    }
    setOrders(prev => prev.filter(order => order.id !== next.id))
    setPicked(null)
    setBoardNote('')
    setUndoShip(next)
    window.clearTimeout(undoTimer.current)
    undoTimer.current = window.setTimeout(() => setUndoShip(null), 5000)
  }

  const restoreShip = async () => {
    if (!undoShip || moving) return
    const next = { ...undoShip, completed: false }
    delete next.completedOn
    setMoving(true)
    const ok = await updateOrder(next, { includeMoney: false })
    setMoving(false)
    if (!ok) {
      setBoardNote('출고 완료를 되돌리지 못했습니다.')
      return
    }
    window.clearTimeout(undoTimer.current)
    setUndoShip(null)
    setOrders(prev => (prev.some(order => order.id === next.id) ? prev : [next, ...prev]))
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
        targetQty: current?.targetQty ?? targetQty ?? defaultTarget(size),
        orderStatus: current?.orderStatus ?? 'none',
        orderedQty: current?.orderedQty ?? 0,
        orderedAt: current?.orderedAt ?? null,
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
    rememberQty(size, result.qty, current?.minQty ?? 2, current?.targetQty ?? defaultTarget(size))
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
    rememberQty(qtyEdit.size, result.qty, current?.minQty ?? 2, current?.targetQty ?? defaultTarget(qtyEdit.size))
    setQtyEdit(null)
  }

  const fillNeedQty = (list: TshirtStockRow[]) => {
    const next: Record<string, string> = {}
    list.forEach(row => {
      const need = orderNeed(row)
      if (need > 0) next[`${row.id}:order`] = String(need)
      if (row.orderedQty > 0) next[`${row.id}:receive`] = String(row.orderedQty)
    })
    setNeedQty(next)
  }

  const openNeed = () => {
    fillNeedQty(actionRows)
    setNeedOpen(true)
  }

  const bumpNeed = (id: string, delta: number) => {
    setNeedQty(prev => ({ ...prev, [id]: String(Math.max(1, (Number(prev[id]) || 0) + delta)) }))
  }

  const reloadStock = async () => {
    const loaded = await loadTshirtStock()
    if (!loaded.error) setRows(loaded.rows)
    return loaded
  }

  const addOrder = async (kind: TshirtKind, color: TshirtColor, size: string, qty: number) => {
    if (busyRef.current) return false
    if (qty <= 0) {
      setStockNote('수량을 입력해 주세요.')
      return false
    }
    const id = `${kind}_${color}_${size}`
    busyRef.current = id
    setBusyId(id)
    const result = await markTshirtOrdered(kind, color, size, qty)
    busyRef.current = ''
    setBusyId('')
    if (result.error) {
      setStockNote(result.error)
      return false
    }
    setStockNote('')
    await reloadStock()
    return true
  }

  const saveTargets = async (updates: { row: TshirtStockRow; target: number }[]) => {
    if (busyRef.current) return
    busyRef.current = 'target'
    setBusyId('target')
    for (const item of updates) {
      const result = await setTshirtTarget(item.row.kind, item.row.color, item.row.size, item.target)
      if (result.error || result.target == null) {
        busyRef.current = ''
        setBusyId('')
        setStockNote(result.error || '기준 수량을 저장하지 못했습니다.')
        await reloadStock()
        return
      }
    }
    busyRef.current = ''
    setBusyId('')
    setStockNote('')
    await reloadStock()
    setTargetOpen(false)
  }

  const runNeed = async (row: TshirtStockRow, action: 'order' | 'receive' | 'cancel') => {
    if (busyRef.current) return
    if (action === 'cancel' && !window.confirm(`${stockLabel(row)} ${row.size} 발주를 취소할까요?`)) return
    const key = action === 'receive' ? `${row.id}:receive` : `${row.id}:order`
    const qty = Math.max(0, Number(needQty[key]) || 0)
    if (action !== 'cancel' && qty <= 0) {
      setStockNote('수량을 입력해 주세요.')
      return
    }
    if (action === 'receive' && qty > row.orderedQty) {
      setStockNote('수령 수량이 발주중 수량보다 많습니다.')
      return
    }
    busyRef.current = row.id
    setBusyId(row.id)
    const result = action === 'order'
      ? await markTshirtOrdered(row.kind, row.color, row.size, qty)
      : action === 'receive'
        ? await receiveTshirtOrder(row.kind, row.color, row.size, qty)
        : await cancelTshirtOrder(row.kind, row.color, row.size)
    busyRef.current = ''
    setBusyId('')
    if (result.error) {
      setStockNote(result.error)
      return
    }
    setStockNote('')
    const loaded = await loadTshirtStock()
    if (!loaded.error) {
      setRows(loaded.rows)
      fillNeedQty(loaded.rows.filter(item => orderNeed(item) > 0 || item.orderedQty > 0))
    }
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
          <button type="button" className={tab === 'board' ? 'kioskTabOn' : 'kioskTab'} onClick={() => { setTab('board'); setLaneMenu(false) }}>작업 현황판</button>
          <button type="button" className={tab === 'stock' ? 'kioskTabOn' : 'kioskTab'} onClick={() => { setTab('stock'); setLaneMenu(false) }}>티셔츠 재고</button>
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
            <div className="kioskLanePick">
              <button type="button" className="kioskLaneHead kioskLaneHeadBtn" data-tone={laneTone} aria-expanded={laneMenu} onClick={() => setLaneMenu(openMenu => !openMenu)}>
                <i className="kioskLaneDot" aria-hidden="true" />
                <span>{laneTitle}</span>
                <b aria-hidden="true">▾</b>
                <em>{laneCount}</em>
              </button>
              {laneMenu ? (
                <>
                  <button type="button" className="kioskLaneShade" aria-label="목록 메뉴 닫기" onClick={() => setLaneMenu(false)} />
                  <div className="kioskLaneMenu" role="menu">
                    <button type="button" role="menuitem" data-tone="all" data-on={laneFilter === 'all' ? '1' : undefined} onClick={() => { setLaneFilter('all'); setLaneMenu(false) }}>
                      <i className="kioskLaneDot" aria-hidden="true" />
                      <span>전체 목록</span>
                      <em>{visible.length}</em>
                      {laneFilter === 'all' ? <b>✓</b> : null}
                    </button>
                    {lanes.map(lane => {
                      const count = laneGroups[lane.id]?.length ?? 0
                      const on = laneFilter === lane.id
                      return (
                        <button key={lane.id} type="button" role="menuitem" data-tone={lane.tone} data-empty={count === 0 ? '1' : undefined} data-on={on ? '1' : undefined} onClick={() => { setLaneFilter(lane.id); setLaneMenu(false) }}>
                          <i className="kioskLaneDot" aria-hidden="true" />
                          <span>{lane.name}</span>
                          <em>{count}</em>
                          {on ? <b>✓</b> : null}
                        </button>
                      )
                    })}
                  </div>
                </>
              ) : null}
            </div>
            {visible.length === 0 ? <p className="kioskEmpty">{orders.length === 0 ? '대기 중인 발주서가 없습니다.' : '이 조건의 발주서가 없습니다.'}</p> : null}
            {visible.length > 0 && sections.length === 0 ? <p className="kioskEmpty">이 목록의 발주서가 없습니다.</p> : null}
            {sections.map(section => (
              <section key={section.id} className="kioskLane" data-tone={section.tone}>
                {laneFilter === 'all' ? (
                  <header className="kioskLaneHead" data-tone={section.tone}>
                    <i className="kioskLaneDot" aria-hidden="true" />
                    <h2>{section.name}</h2>
                    <em>{section.items.length}</em>
                  </header>
                ) : null}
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
            <div className="kioskStockHead">
              <button type="button" className="kioskTargetBtn" aria-label="기준 설정" onClick={() => {
                setAdultTarget('10')
                setKidsTarget('5')
                setTargetFilter(filter)
                setTargetDraft(Object.fromEntries(rows.map(row => [row.id, String(row.targetQty)])))
                setTargetOpen(true)
              }}>⚙</button>
            </div>
            <div className="kioskFilters">
              {STOCK_FILTERS.map(item => {
                const on = filter.kind === item.kind && filter.color === item.color
                const held = rows
                  .filter(row => row.kind === item.kind && row.color === item.color)
                  .reduce((sum, row) => sum + row.qty, 0)
                return (
                  <button
                    key={item.label}
                    type="button"
                    className={on ? 'kioskFilterOn' : 'kioskFilter'}
                    data-kind={item.kind}
                    onClick={() => setFilter(item)}
                  >
                    <ShirtIcon kind={item.kind} color={item.color} />
                    <span>{item.short}</span>
                    <small>{held}장</small>
                  </button>
                )
              })}
            </div>
            {stockNote ? <p className="kioskNote">{stockNote}</p> : null}
            {rows.length > 0 && !rows.some(row => row.size === '4XL' || row.size === 'SS' || row.size === '110') ? (
              <p className="kioskNote">새 사이즈 표가 아직 서버에 없습니다. 수량은 기존 사이즈만 보입니다.</p>
            ) : null}
            {needBar ? (
              <button type="button" className={shortRows.length > 0 ? 'kioskNeedBar' : 'kioskNeedBar kioskNeedBarWait'} onClick={openNeed}>
                {needBar}
              </button>
            ) : null}
            <div className="kioskStockList">
              {orderedSizes(filter.kind).map(size => {
                const row = shown.find(item => item.size === size)
                const qty = row?.qty
                const tone = row ? stockTone(row.qty, row.minQty) : ''
                return (
                  <div key={size} className="kioskStockRow" data-low={tone || undefined}>
                    <b>{size}{row && row.orderedQty > 0 ? <small>발주중 {row.orderedQty}</small> : null}</b>
                    <button type="button" disabled={!!busyId || !row} onClick={() => { void changeQty(size, -1) }}>-1</button>
                    <button type="button" className="kioskStockQty" data-low={tone || undefined} disabled={!row} onClick={() => { setOrderAdd('1'); setQtyEdit({ size, value: String(qty ?? 0) }) }}>{row ? qty : '—'}</button>
                    <button type="button" disabled={!!busyId || !row} onClick={() => { void changeQty(size, 1) }}>+1</button>
                  </div>
                )
              })}
            </div>
            {qtyEdit ? (
              <div className="kioskModalBack">
                <form className="kioskQtyPad" onSubmit={event => { event.preventDefault(); void commitQty() }}>
                  <h2>{qtyEdit.size} 수량</h2>
                  <input inputMode="numeric" pattern="[0-9]*" value={qtyEdit.value} onChange={event => setQtyEdit({ ...qtyEdit, value: event.target.value.replace(/[^\d]/g, '') })} onFocus={event => event.target.select()} aria-label={`${qtyEdit.size} 수량`} autoFocus />
                  <div className="kioskModalActions">
                    <button type="button" className="kioskClose" onClick={() => setQtyEdit(null)}>취소</button>
                    <button type="submit" className="kioskDone" disabled={!!busyId}>저장</button>
                  </div>
                  <div className="kioskOrderAdd">
                    <p>발주 추가</p>
                    <input inputMode="numeric" pattern="[0-9]*" value={orderAdd} onChange={event => setOrderAdd(event.target.value.replace(/[^\d]/g, ''))} onFocus={event => event.target.select()} aria-label={`${qtyEdit.size} 발주 추가 수량`} />
                    <button type="button" disabled={!!busyId} onClick={() => { void addOrder(filter.kind, filter.color, qtyEdit.size, Math.max(0, Number(orderAdd) || 0)).then(ok => { if (ok) setQtyEdit(null) }) }}>발주 추가</button>
                  </div>
                  {(() => {
                    const current = rows.find(row => row.kind === filter.kind && row.color === filter.color && row.size === qtyEdit.size)
                    if (!current || current.orderedQty <= 0) return null
                    return (
                      <div className="kioskOrderAdd">
                        <p>발주중 {current.orderedQty}벌</p>
                        <button type="button" disabled={!!busyId} onClick={() => { void receiveTshirtOrder(current.kind, current.color, current.size, current.orderedQty).then(async result => { if (result.error) setStockNote(result.error); else { setStockNote(''); await reloadStock(); setQtyEdit(null) } }) }}>수령 완료</button>
                      </div>
                    )
                  })()}
                </form>
              </div>
            ) : null}
            {needOpen ? (
              <div className="kioskModalBack">
                <div className="kioskNeedPanel" role="dialog" aria-label="발주 필요">
                  <h2>{needBar || '발주 필요'}</h2>
                  <div className="kioskNeedList">
                    {actionRows.map(row => {
                      const need = orderNeed(row)
                      const waiting = row.orderedQty > 0
                      const orderKey = `${row.id}:order`
                      const receiveKey = `${row.id}:receive`
                      const note = waiting && need > 0
                        ? `현재 ${row.qty}장 · 발주중 ${row.orderedQty}벌 · 추가 ${need}벌`
                        : waiting
                          ? `현재 ${row.qty}장 · 발주중 ${row.orderedQty}벌`
                          : `현재 ${row.qty}장 · 필요 ${need}벌`
                      return (
                        <div key={row.id} className={waiting && need === 0 ? 'kioskNeedRow kioskNeedRowWait' : 'kioskNeedRow'}>
                          <div className="kioskNeedLine">
                            <div className="kioskNeedInfo">
                              <strong>{stockLabel(row)} {row.size}</strong>
                              <small>{note}</small>
                            </div>
                            {need > 0 ? (
                              <>
                                <div className="kioskNeedQty">
                                  <button type="button" disabled={!!busyId} onClick={() => bumpNeed(orderKey, -1)}>-</button>
                                  <input inputMode="numeric" pattern="[0-9]*" value={needQty[orderKey] ?? ''} onChange={event => setNeedQty(prev => ({ ...prev, [orderKey]: event.target.value.replace(/[^\d]/g, '') }))} onFocus={event => event.target.select()} aria-label={`${stockLabel(row)} ${row.size} 발주 수량`} />
                                  <button type="button" disabled={!!busyId} onClick={() => bumpNeed(orderKey, 1)}>+</button>
                                </div>
                                <button type="button" className="kioskNeedOrder" disabled={!!busyId} onClick={() => { void runNeed(row, 'order') }}>발주 완료</button>
                              </>
                            ) : (
                              <>
                                <div className="kioskNeedQty">
                                  <button type="button" disabled={!!busyId} onClick={() => bumpNeed(receiveKey, -1)}>-</button>
                                  <input inputMode="numeric" pattern="[0-9]*" value={needQty[receiveKey] ?? ''} onChange={event => setNeedQty(prev => ({ ...prev, [receiveKey]: event.target.value.replace(/[^\d]/g, '') }))} onFocus={event => event.target.select()} aria-label={`${stockLabel(row)} ${row.size} 수령 수량`} />
                                  <button type="button" disabled={!!busyId} onClick={() => bumpNeed(receiveKey, 1)}>+</button>
                                </div>
                                <div className="kioskNeedActs">
                                  <button type="button" className="kioskNeedReceive" disabled={!!busyId} onClick={() => { void runNeed(row, 'receive') }}>수령 완료</button>
                                  <button type="button" className="kioskNeedCancel" disabled={!!busyId} onClick={() => { void runNeed(row, 'cancel') }}>취소</button>
                                </div>
                              </>
                            )}
                          </div>
                          {waiting && need > 0 ? (
                            <div className="kioskNeedLine">
                              <div className="kioskNeedInfo">
                                <small>수령 수량</small>
                              </div>
                              <div className="kioskNeedQty">
                                <button type="button" disabled={!!busyId} onClick={() => bumpNeed(receiveKey, -1)}>-</button>
                                <input inputMode="numeric" pattern="[0-9]*" value={needQty[receiveKey] ?? ''} onChange={event => setNeedQty(prev => ({ ...prev, [receiveKey]: event.target.value.replace(/[^\d]/g, '') }))} onFocus={event => event.target.select()} aria-label={`${stockLabel(row)} ${row.size} 수령 수량`} />
                                <button type="button" disabled={!!busyId} onClick={() => bumpNeed(receiveKey, 1)}>+</button>
                              </div>
                              <div className="kioskNeedActs">
                                <button type="button" className="kioskNeedReceive" disabled={!!busyId} onClick={() => { void runNeed(row, 'receive') }}>수령 완료</button>
                                <button type="button" className="kioskNeedCancel" disabled={!!busyId} onClick={() => { void runNeed(row, 'cancel') }}>취소</button>
                              </div>
                            </div>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                  <button type="button" className="kioskNeedMore" onClick={() => { setOtherKind(filter.kind); setOtherColor(filter.color); setOtherSize(adultSizes(filter.kind)[0]); setOtherQty('1'); setOtherOpen(true) }}>+ 다른 사이즈 발주 추가</button>
                  <button type="button" className="kioskNeedClose" onClick={() => setNeedOpen(false)}>닫기</button>
                </div>
              </div>
            ) : null}
            {otherOpen ? (
              <div className="kioskModalBack">
                <div className="kioskQtyPad" role="dialog" aria-label="다른 사이즈 발주 추가">
                  <h2>다른 사이즈 발주 추가</h2>
                  <div className="kioskOtherPick">
                    {STOCK_FILTERS.map(item => (
                      <button key={item.label} type="button" className={otherKind === item.kind && otherColor === item.color ? 'kioskFilterOn' : 'kioskFilter'} data-kind={item.kind} onClick={() => { setOtherKind(item.kind); setOtherColor(item.color); setOtherSize(adultSizes(item.kind)[0]) }}>{item.short}</button>
                    ))}
                  </div>
                  <div className="kioskOtherPick">
                    {orderedSizes(otherKind).map(size => (
                      <button key={size} type="button" className={otherSize === size ? 'kioskLaneChipOn' : 'kioskLaneChip'} onClick={() => setOtherSize(size)}>{size}</button>
                    ))}
                  </div>
                  <input inputMode="numeric" pattern="[0-9]*" value={otherQty} onChange={event => setOtherQty(event.target.value.replace(/[^\d]/g, ''))} onFocus={event => event.target.select()} aria-label="발주 추가 수량" />
                  <div className="kioskModalActions">
                    <button type="button" className="kioskClose" onClick={() => setOtherOpen(false)}>취소</button>
                    <button type="button" className="kioskDone" disabled={!!busyId} onClick={() => { void addOrder(otherKind, otherColor, otherSize, Math.max(0, Number(otherQty) || 0)).then(ok => { if (ok) setOtherOpen(false) }) }}>발주 추가</button>
                  </div>
                </div>
              </div>
            ) : null}
            {targetOpen ? (
              <div className="kioskModalBack">
                <div className="kioskTargetPanel" role="dialog" aria-label="기준 설정">
                  <h2>기준 설정</h2>
                  <p>0이면 발주 필요에서 빠집니다. 공통 기준 저장은 면·기능, 화이트·블랙 전체에 적용됩니다.</p>
                  {stockNote ? <p className="kioskNote">{stockNote}</p> : null}
                  <div className="kioskTargetCommon">
                    <div className="kioskTargetCommonFields">
                      <label>성인 공통<input inputMode="numeric" pattern="[0-9]*" value={adultTarget} onChange={event => setAdultTarget(event.target.value.replace(/[^\d]/g, ''))} /></label>
                      <label>아동 공통<input inputMode="numeric" pattern="[0-9]*" value={kidsTarget} onChange={event => setKidsTarget(event.target.value.replace(/[^\d]/g, ''))} /></label>
                    </div>
                    <button type="button" className="kioskCommonSave" disabled={!!busyId} onClick={() => {
                      const adult = Math.max(0, Number(adultTarget) || 0)
                      const kids = Math.max(0, Number(kidsTarget) || 0)
                      void saveTargets(rows.map(row => ({ row, target: (KIDS_SIZES as readonly string[]).includes(row.size) ? kids : adult })))
                    }}>공통 기준 저장</button>
                  </div>
                  <div className="kioskFilters kioskTargetFilters">
                    {STOCK_FILTERS.map(item => (
                      <button key={item.label} type="button" className={targetFilter.kind === item.kind && targetFilter.color === item.color ? 'kioskFilterOn' : 'kioskFilter'} data-kind={item.kind} onClick={() => setTargetFilter(item)}>
                        <span>{item.short}</span>
                      </button>
                    ))}
                  </div>
                  <div className="kioskTargetList">
                    {orderedSizes(targetFilter.kind).map(size => {
                      const row = rows.find(item => item.kind === targetFilter.kind && item.color === targetFilter.color && item.size === size)
                      return (
                        <label key={`${targetFilter.kind}-${targetFilter.color}-${size}`}>{size}
                          <input inputMode="numeric" pattern="[0-9]*" disabled={!row} value={row ? targetDraft[row.id] ?? String(row.targetQty) : ''} onChange={event => row && setTargetDraft(prev => ({ ...prev, [row.id]: event.target.value.replace(/[^\d]/g, '') }))} />
                        </label>
                      )
                    })}
                  </div>
                  <div className="kioskModalActions">
                    <button type="button" className="kioskClose" onClick={() => setTargetOpen(false)}>닫기</button>
                    <button type="button" className="kioskDone" disabled={!!busyId} onClick={() => {
                      void saveTargets(rows.filter(row => row.kind === targetFilter.kind && row.color === targetFilter.color).map(row => ({ row, target: Math.max(0, Number(targetDraft[row.id]) || 0) })))
                    }}>이 종류 저장</button>
                  </div>
                </div>
              </div>
            ) : null}
          </>
        )}
        <a className="kioskOrderLink" href="/">발주서로 가기</a>
      </div>
      {undoShip ? (
        <div className="kioskToast" role="status">
          <span>출고 완료 처리했습니다</span>
          <button type="button" disabled={moving} onClick={() => { void restoreShip() }}>되돌리기</button>
        </div>
      ) : null}
    </div>
  )
}
