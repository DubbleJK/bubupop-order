import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { ORDER_TYPE_LABELS, boardItemLines, dateFromKey, dateKeyFromDate, deliveryView, formatKoreanDate, formatOrderText, orderWrittenAt, scheduledDueDay } from './lib/orderFormat'
import { FINAL_LANE, groupByLane, laneIdsFor, listTone, PRINT_LANE, type OrderListDef } from './lib/orderLanes'
import type { OrderListItem } from './types'
import { checkPhrase, type CheckRequest } from './lib/inventoryChecks'
import { OrderCheckList } from './InventoryView'
import styles from './App.module.css'

function dueLineOf(item: OrderListItem): { text: string; urgent: boolean } {
  const view = deliveryView(item)
  const due = scheduledDueDay(item)
  if (!due) return { text: view.display, urgent: view.urgent }
  const date = formatKoreanDate(due).replace(/^\d{4}년\s*/, '')
  return { text: `${view.urgent ? '당일/긴급' : '납기'} ${date}`, urgent: view.urgent }
}

function boardDue(item: OrderListItem): { text: string; urgent: boolean } {
  const due = dueLineOf(item)
  const date = due.text.replace(/^(당일\/긴급|납기)\s*/, '')
  return { text: date || due.text, urgent: due.urgent }
}

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토']

function shortDate(date: Date): string {
  return `${date.getMonth() + 1}/${date.getDate()}(${WEEKDAYS[date.getDay()]})`
}

function writtenDate(item: OrderListItem): string {
  const fromKey = item.dateKey ? dateFromKey(item.dateKey) : null
  return shortDate(fromKey ?? orderWrittenAt(item))
}

function dueDateText(item: OrderListItem): string {
  const due = scheduledDueDay(item)
  if (!due) return item.deliveryLabel.trim() || '미입력'
  return shortDate(due)
}

function checkText(item: OrderListItem): string {
  return [
    item.taxInvoice ? '세금계산서' : '',
    item.quick ? '퀵' : '',
    item.parcel ? '택배' : '',
    item.visitPickup ? '방문수령' : '',
  ].filter(Boolean).join(' · ')
}

const PILL_BY_LABEL: Record<string, string> = {
  POP: 'pop',
  DTF: 'dtf',
  '스티커': 'sticker',
  'UV출력물': 'uv',
  '티셔츠': 'tshirt',
  '명함': 'card',
  '배너': 'banner',
}

function columnTheme(title: string, id: string, tone: string): string {
  if (id === PRINT_LANE || title === '할일 목록') return 'amber'
  if (title.includes('월요일')) return 'emerald'
  if (title.includes('은진')) return 'orange'
  if (title.includes('확인')) return 'blue'
  if (title.includes('컨펌')) return 'pink'
  if (id === 'today') return 'rose'
  if (id === 'tomorrow') return 'blue'
  if (id === 'later' || id === 'none') return 'slate'
  const themes = ['amber', 'blue', 'emerald', 'purple', 'rose', 'teal', 'orange', 'indigo', 'pink', 'lime']
  return themes[Number(tone)] || 'slate'
}

function cardPills(item: OrderListItem, urgent: boolean): { kind: string; label: string }[] {
  const labels = new Set<string>()
  item.orderBlocks?.forEach(block => {
    const label = ORDER_TYPE_LABELS[block.orderType]
    if (label && label !== '지출') labels.add(label)
  })
  if (labels.size === 0 && item.orderProduct.trim()) {
    item.orderProduct.split(/[,+/·]/).map(part => part.trim()).filter(Boolean).forEach(part => labels.add(part))
  }
  const pills = [...labels].map(label => ({ kind: PILL_BY_LABEL[label] || 'plain', label }))
  if (item.parcel) pills.push({ kind: 'parcel', label: '택배' })
  if (item.visitPickup) pills.push({ kind: 'visit', label: '방문수령' })
  if (item.quick) pills.push({ kind: 'quick', label: '퀵' })
  if (urgent) pills.push({ kind: 'urgent', label: '당일/긴급' })
  return pills
}

function BoardDetail({
  item,
  onProof,
  onEdit,
}: {
  item: OrderListItem
  onProof: (item: OrderListItem) => void
  onEdit: (item: OrderListItem) => void
}) {
  const detail = boardItemLines({
    ordererName: item.ordererName,
    orderChannel: item.orderChannel,
    deliveryDate: item.deliveryDate,
    deliveryDateOther: item.deliveryDateOther,
    memo: item.memo,
    orderBlocks: item.orderBlocks ?? [],
    writtenAt: item.dateKey ? dateFromKey(item.dateKey) ?? orderWrittenAt(item) : orderWrittenAt(item),
    dueDate: item.dueDate,
    asOf: new Date(),
    taxInvoice: item.taxInvoice,
    quick: item.quick,
    parcel: item.parcel,
    visitPickup: item.visitPickup,
  }, item.fullText)
  const checks = checkText(item)
  const facts = [
    { label: '작성일', value: writtenDate(item) },
    { label: '채널', value: item.orderChannel.trim() || '미입력' },
    { label: '수령일', value: dueDateText(item) },
    ...(checks ? [{ label: '추가체크', value: checks }] : []),
  ]
  return (
    <div className={styles.progressDetail} data-board-detail="" onClick={event => event.stopPropagation()}>
      <div className={styles.progressFacts}>
        {facts.map(fact => (
          <div key={fact.label} className={styles.progressFact}>
            <span>{fact.label}</span>
            <strong>{fact.value}</strong>
          </div>
        ))}
      </div>
      {detail.note ? (
        <div className={styles.progressNote}>
          <span>추가 지시</span>
          <strong>{detail.note}</strong>
        </div>
      ) : null}
      {detail.rows.length === 0 ? <p className={styles.progressItemEmpty}>품목 없음</p> : null}
      {detail.rows.map((row, index) => (
        <div key={`${row.category}-${index}`} className={styles.progressItem}>
          <p className={styles.progressItemName}>[{row.category}] {row.spec}</p>
          {row.quantity && row.quantity !== '미입력' || row.memo ? (
            <p className={styles.progressItemMeta}>
              {row.quantity && row.quantity !== '미입력' ? <span className={styles.progressQty}>수량 {row.quantity}</span> : null}
              {row.memo ? <span>{row.memo}</span> : null}
            </p>
          ) : null}
        </div>
      ))}
      <div className={styles.progressDetailActions}>
        {item.orderBlocks?.length ? (
          <button
            type="button"
            className={styles.orderListEditBtn}
            onPointerDown={event => event.stopPropagation()}
            onClick={event => {
              event.stopPropagation()
              onEdit(item)
            }}
          >
            수정
          </button>
        ) : <span />}
        <button
          type="button"
          className={styles.orderListProofBtn}
          onPointerDown={event => event.stopPropagation()}
          onClick={event => {
            event.stopPropagation()
            onProof(item)
          }}
        >
          시안
        </button>
      </div>
    </div>
  )
}

function cardSummary(item: OrderListItem): string {
  const memo = item.memo.trim()
  if (memo) return memo
  const channel = item.orderChannel.trim()
  if (channel) return channel
  return item.deliveryLabel.trim()
}

function OrderLane({
  lane,
  title,
  items,
  emptyText,
  selectedIds,
  expandedId,
  editingId,
  draggingId,
  dropIndex,
  onToggleSelected,
  onToggleExpanded,
  onProof,
  onEdit,
  onComplete,
  onDelete,
  onDragStart,
  checks,
  onSaveCheck,
  onOpenStock,
  tone,
}: {
  lane: string
  title: string
  items: OrderListItem[]
  emptyText?: string
  selectedIds: string[]
  expandedId: string | null
  editingId: string | null
  draggingId: string | null
  dropIndex: number | null
  onToggleSelected: (id: string) => void
  onToggleExpanded: (id: string) => void
  onProof: (item: OrderListItem) => void
  onEdit: (item: OrderListItem) => void
  onComplete: (item: OrderListItem) => void
  onDelete: (id: string) => void
  onDragStart: (event: ReactPointerEvent<HTMLButtonElement>, id: string) => void
  checks: CheckRequest[]
  onSaveCheck: (row: CheckRequest) => void
  onOpenStock: (groupId: string, itemId: string | null) => void
  tone: string
}) {
  return (
    <div className={styles.orderLane} data-lane={lane} data-tone={tone}>
      <div className={styles.laneHead}>
        <h2 className={styles.laneTitle}>{title}</h2>
      </div>
      {items.length === 0 ? (
        <p className={`${styles.orderListEmptyDrop} ${dropIndex === 0 ? styles.orderListDropEnd : ''}`}>{emptyText}</p>
      ) : (
        <ul className={`${styles.orderList} ${dropIndex === items.length ? styles.orderListDropEnd : ''}`}>
          {items.map((item, index) => (
            <li
              key={item.id}
              className={`${styles.orderListItem} ${draggingId === item.id ? styles.orderListItemDragging : ''} ${dropIndex === index ? styles.orderListItemBefore : ''}`}
              data-order-row
              data-lane={lane}
              data-index={index}
            >
              <label className={styles.printCheck}>
                <input
                  type="checkbox"
                  checked={selectedIds.includes(item.id)}
                  onChange={() => onToggleSelected(item.id)}
                />
              </label>
              <button
                type="button"
                className={styles.orderListSummary}
                aria-expanded={expandedId === item.id}
                onClick={() => onToggleExpanded(item.id)}
              >
                <span className={styles.orderListMain}>
                  {editingId === item.id ? <span className={styles.editMark}>수정 중</span> : null}
                  {index + 1}. {item.ordererName || '(주문자 없음)'} - {item.orderProduct}
                  {item.taxInvoice ? <span className={styles.checkMark}>세금</span> : null}
                  {item.quick ? <span className={styles.checkMark}>퀵</span> : null}
                  {item.parcel ? <span className={styles.checkMark}>택배</span> : null}
                  {item.visitPickup ? <span className={styles.checkMark}>방문</span> : null}
                </span>
                {(() => {
                  const pending = checks.filter(row => row.sourceOrderId === item.id && row.status === 'pending')
                  if (pending.length === 0) return null
                  const extra = pending.length > 1 ? ` 외 ${pending.length - 1}건` : ''
                  return <span className={styles.orderCheckHint}>{checkPhrase(pending[0])}{extra}</span>
                })()}
                <span className={dueLineOf(item).urgent ? styles.orderListDueUrgent : styles.orderListDue}>
                  <span>{dueLineOf(item).text}</span>
                  <span className={styles.orderListToggle}>{expandedId === item.id ? '접기' : '보기'}</span>
                </span>
              </button>
              <span className={styles.orderListItemActions}>
                <button type="button" className={styles.orderListProofBtn} onClick={() => onProof(item)}>
                  시안
                </button>
                {item.orderBlocks?.length > 0 && (
                  <button type="button" className={styles.orderListEditBtn} onClick={() => onEdit(item)}>
                    수정
                  </button>
                )}
                <button type="button" className={styles.orderListDoneBtn} onClick={() => onComplete(item)}>
                  완료
                </button>
                <button type="button" className={styles.orderListDeleteBtn} onClick={() => onDelete(item.id)}>
                  삭제
                </button>
              </span>
              <button
                type="button"
                className={styles.orderDrag}
                aria-label="순서 바꾸기"
                onPointerDown={event => onDragStart(event, item.id)}
              >
                ⠿
              </button>
              {expandedId === item.id && (
                <div className={styles.orderListDetail}>
                  <pre className={styles.orderPreview}>
                    {item.orderBlocks?.length
                      ? formatOrderText({
                          ordererName: item.ordererName,
                          orderChannel: item.orderChannel,
                          deliveryDate: item.deliveryDate,
                          deliveryDateOther: item.deliveryDateOther,
                          memo: item.memo,
                          orderBlocks: item.orderBlocks,
                          writtenAt: orderWrittenAt(item),
                          dueDate: item.dueDate,
                          asOf: new Date(),
                          taxInvoice: item.taxInvoice,
                          quick: item.quick,
                          parcel: item.parcel,
                          visitPickup: item.visitPickup,
                        })
                      : item.fullText || '저장된 내용이 없습니다.'}
                  </pre>
                  <OrderCheckList
                    rows={checks.filter(row => row.sourceOrderId === item.id && row.status !== 'cancelled')}
                    onSave={onSaveCheck}
                    onOpenStock={onOpenStock}
                  />
                  {(item.designImages ?? []).length > 0 && (
                    <div className={styles.imagePreview}>
                      {item.designImages.map((src, imgIndex) => (
                        <img key={imgIndex} src={src} alt={`시안 ${imgIndex + 1}`} className={styles.thumb} />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function OrderQueues({
  orders,
  selectedIds,
  expandedId,
  editingId,
  saveNotice,
  printNotice,
  allSelected,
  onToggleSelected,
  onToggleExpanded,
  onProof,
  onEdit,
  onComplete,
  onDelete,
  onToggleSelectAll,
  onPrint,
  onClear,
  onMove,
  lists,
  checks,
  onSaveCheck,
  onOpenStock,
}: {
  orders: OrderListItem[]
  selectedIds: string[]
  expandedId: string | null
  editingId: string | null
  saveNotice: string
  printNotice: string
  allSelected: boolean
  onToggleSelected: (id: string) => void
  onToggleExpanded: (id: string) => void
  onProof: (item: OrderListItem) => void
  onEdit: (item: OrderListItem) => void
  onComplete: (item: OrderListItem) => void
  onDelete: (id: string) => void
  onToggleSelectAll: () => void
  onPrint: () => void
  onClear: () => void
  onMove: (id: string, lane: string, index: number) => void
  lists: OrderListDef[]
  checks: CheckRequest[]
  onSaveCheck: (row: CheckRequest) => void
  onOpenStock: (groupId: string, itemId: string | null) => void
}) {
  const dragId = useRef<string | null>(null)
  const dropRef = useRef<{ lane: string; index: number } | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [drop, setDrop] = useState<{ lane: string; index: number } | null>(null)
  const laneIds = laneIdsFor(orders, lists)
  const lanes = groupByLane(orders, laneIds)

  const rememberDrop = (next: { lane: string; index: number } | null) => {
    dropRef.current = next
    setDrop(next)
  }

  const startDrag = (event: ReactPointerEvent<HTMLButtonElement>, id: string) => {
    if (event.button !== 0) return
    event.preventDefault()
    dragId.current = id
    setDraggingId(id)
    const move = (ev: PointerEvent) => {
      if (ev.clientY < 72) window.scrollBy(0, -14)
      else if (ev.clientY > window.innerHeight - 72) window.scrollBy(0, 14)
      const hit = document.elementFromPoint(ev.clientX, ev.clientY)
      const row = hit?.closest<HTMLElement>('[data-order-row]')
      const zone = hit?.closest<HTMLElement>('[data-lane]')
      if (row) {
        const rect = row.getBoundingClientRect()
        const after = ev.clientY > rect.top + rect.height / 2
        rememberDrop({
          lane: row.dataset.lane || PRINT_LANE,
          index: Number(row.dataset.index) + (after ? 1 : 0),
        })
      } else if (zone) {
        const count = zone.querySelectorAll('[data-order-row]').length
        rememberDrop({ lane: zone.dataset.lane || PRINT_LANE, index: count })
      }
    }
    const end = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      const movingId = dragId.current
      const target = dropRef.current
      dragId.current = null
      rememberDrop(null)
      setDraggingId(null)
      if (movingId && target) onMove(movingId, target.lane, target.index)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  }

  const laneProps = {
    selectedIds,
    expandedId,
    editingId,
    draggingId,
    onToggleSelected,
    onToggleExpanded,
    onProof,
    onEdit,
    onComplete,
    onDelete,
    onDragStart: startDrag,
    checks,
    onSaveCheck,
    onOpenStock,
  }

  return (
    <section className={styles.orderListSection}>
      {saveNotice ? <p className={styles.ledgerPwError}>{saveNotice}</p> : null}
      {laneIds.map(lane => {
        const named = lists.find(list => list.id === lane)
        const title = named?.name || (lane === PRINT_LANE ? '할일 목록' : lane === FINAL_LANE ? '최종 목록' : '추가 목록')
        const items = lanes[lane] ?? []
        const emptyText =
          lane === PRINT_LANE
            ? orders.length === 0
              ? '완료하지 않은 발주서가 없습니다.'
              : '할일 목록이 비어 있습니다.'
            : lane === FINAL_LANE
              ? '확인할 건을 여기로 끌어 놓으세요.'
              : '이 목록이 비어 있습니다.'
        return (
          <OrderLane
            key={lane}
            {...laneProps}
            lane={lane}
            title={title}
            items={items}
            emptyText={emptyText}
            dropIndex={drop?.lane === lane ? drop.index : null}
            tone={listTone(lists.find(list => list.id === lane) ?? { id: lane })}
          />
        )
      })}
      {orders.length > 0 ? (
        <>
          <div className={styles.orderListActions}>
            <button type="button" className={styles.clearAllBtn} onClick={onToggleSelectAll}>
              {allSelected ? '선택 해제' : '전체 선택'}
            </button>
            <div className={styles.orderListActionPair}>
              <button type="button" className={styles.pdfBtn} onClick={onPrint}>
                선택 항목 출력
              </button>
              <button type="button" className={styles.deleteAllBtn} onClick={onClear}>
                전체목록 삭제
              </button>
            </div>
          </div>
          {printNotice ? <p className={styles.ledgerPwError}>{printNotice}</p> : null}
        </>
      ) : null}
    </section>
  )
}

function shipDayKey(item: OrderListItem): string {
  const due = scheduledDueDay(item)
  return due ? dateKeyFromDate(due) : ''
}

function shipColumns(orders: OrderListItem[], today: string): { id: string; title: string; tone: string; items: OrderListItem[] }[] {
  const tomorrowDate = new Date()
  tomorrowDate.setDate(tomorrowDate.getDate() + 1)
  const tomorrow = dateKeyFromDate(tomorrowDate)
  const todayItems: OrderListItem[] = []
  const tomorrowItems: OrderListItem[] = []
  const laterItems: OrderListItem[] = []
  const noneItems: OrderListItem[] = []
  orders.forEach(item => {
    const key = shipDayKey(item)
    if (!key) noneItems.push(item)
    else if (key <= today) todayItems.push(item)
    else if (key === tomorrow) tomorrowItems.push(item)
    else laterItems.push(item)
  })
  const columns = [
    { id: 'today', title: '오늘 출고', tone: '4', items: byShipRank(todayItems) },
    { id: 'tomorrow', title: '내일 출고', tone: '6', items: byShipRank(tomorrowItems) },
    { id: 'later', title: '이후 출고', tone: '2', items: byShipRank(laterItems) },
  ]
  if (noneItems.length > 0) columns.push({ id: 'none', title: '날짜 없음', tone: '1', items: byShipRank(noneItems) })
  return columns
}

function byShipRank(items: OrderListItem[]): OrderListItem[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const left = a.item.shipRank
      const right = b.item.shipRank
      if (typeof left === 'number' && typeof right === 'number' && left !== right) return left - right
      if (typeof left === 'number') return -1
      if (typeof right === 'number') return 1
      return a.index - b.index
    })
    .map(row => row.item)
}

/** 출고일 칸에서 순서를 바꾸고, 다른 칸이면 납기일도 그 칸에 맞춘다. 변화가 없으면 null */
export function arrangeShipOrders(
  items: OrderListItem[],
  id: string,
  columnId: string,
  index: number,
  today: string,
  tomorrow: string,
): OrderListItem[] | null {
  const groups = new Map<string, OrderListItem[]>()
  ;['today', 'tomorrow', 'later', 'none'].forEach(key => groups.set(key, []))
  items.forEach(item => {
    const key = shipBucket(item, today, tomorrow)
    groups.get(key)?.push(item)
  })
  groups.forEach((list, key) => groups.set(key, byShipRank(list)))
  const fromKey = [...groups.keys()].find(key => groups.get(key)?.some(item => item.id === id))
  if (!fromKey || !groups.has(columnId)) return null
  if (columnId === 'none' && fromKey !== 'none') return null
  const from = groups.get(fromKey) ?? []
  const fromIndex = from.findIndex(item => item.id === id)
  let toIndex = index
  if (fromKey === columnId && fromIndex < toIndex) toIndex -= 1
  toIndex = Math.max(0, toIndex)
  if (fromKey === columnId && fromIndex === toIndex) return null
  const moving: OrderListItem = { ...from[fromIndex] }
  if (fromKey !== columnId) {
    const dueKey = dueKeyForShipColumn(columnId)
    if (!dueKey) return null
    moving.dueDate = dueKey
  }
  const nextFrom = from.filter(item => item.id !== id)
  const dest = fromKey === columnId ? nextFrom : [...(groups.get(columnId) ?? [])]
  dest.splice(Math.min(toIndex, dest.length), 0, moving)
  const ranked = new Map<string, OrderListItem>()
  const touched = fromKey === columnId ? [dest] : [nextFrom, dest]
  touched.forEach(list => {
    list.forEach((item, rank) => ranked.set(item.id, { ...item, shipRank: rank }))
  })
  return items.map(item => ranked.get(item.id) ?? item)
}

function shipBucket(item: OrderListItem, today: string, tomorrow: string): string {
  const key = shipDayKey(item)
  if (!key) return 'none'
  if (key <= today) return 'today'
  if (key === tomorrow) return 'tomorrow'
  return 'later'
}

function dueKeyForShipColumn(columnId: string): string | null {
  const today = new Date()
  if (columnId === 'today') return dateKeyFromDate(today)
  if (columnId === 'tomorrow') {
    const next = new Date(today)
    next.setDate(next.getDate() + 1)
    return dateKeyFromDate(next)
  }
  if (columnId === 'later') {
    const next = new Date(today)
    next.setDate(next.getDate() + 2)
    return dateKeyFromDate(next)
  }
  return null
}

export function ProgressBoard({
  orders,
  lists,
  refreshing,
  moveError,
  onRefresh,
  onClose,
  onMoveGroup,
  onMoveDate,
  onProof,
  onEdit,
}: {
  orders: OrderListItem[]
  lists: OrderListDef[]
  refreshing: boolean
  moveError: string
  onRefresh: () => void
  onClose: () => void
  onMoveGroup: (id: string, lane: string, index: number) => void
  onMoveDate: (id: string, columnId: string, index: number) => void
  onProof: (item: OrderListItem) => void
  onEdit: (item: OrderListItem) => void
}) {
  const [mode, setMode] = useState<'group' | 'date'>('group')
  const [openId, setOpenId] = useState<string | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [drop, setDrop] = useState<{ column: string; index: number } | null>(null)
  const skipClick = useRef(false)
  const dropRef = useRef<{ column: string; index: number } | null>(null)
  const today = dateKeyFromDate(new Date())
  const tomorrowDate = new Date()
  tomorrowDate.setDate(tomorrowDate.getDate() + 1)
  const tomorrow = dateKeyFromDate(tomorrowDate)
  const todayCount = orders.filter(item => {
    const key = shipDayKey(item)
    return key !== '' && key <= today
  }).length
  const tomorrowCount = orders.filter(item => shipDayKey(item) === tomorrow).length
  const laterCount = orders.filter(item => {
    const key = shipDayKey(item)
    return key !== '' && key > tomorrow
  }).length
  const laneIds = laneIdsFor(orders, lists)
  const lanes = groupByLane(orders, laneIds)
  const columns = mode === 'group'
    ? laneIds.map(lane => {
        const named = lists.find(list => list.id === lane)
        return {
          id: lane,
          title: named?.name || (lane === PRINT_LANE ? '할일 목록' : lane === FINAL_LANE ? '최종 목록' : '추가 목록'),
          tone: listTone(named ?? { id: lane }),
          items: lanes[lane] ?? [],
        }
      })
    : shipColumns(orders, today)

  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = prev
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  const rememberDrop = (next: { column: string; index: number } | null) => {
    dropRef.current = next
    setDrop(next)
  }

  const startCardDrag = (event: ReactPointerEvent<HTMLButtonElement>, id: string) => {
    if (event.button !== 0) return
    if ((event.target as HTMLElement).closest('[data-board-detail]')) return
    const pointerId = event.pointerId
    const handle = event.currentTarget
    const startX = event.clientX
    const startY = event.clientY
    let lastX = startX
    let lastY = startY
    let started = false
    let gesture: 'pending' | 'scroll' | 'armed' = 'pending'
    const holdTimer = window.setTimeout(() => {
      if (gesture === 'pending') gesture = 'armed'
    }, 300)
    const place = (ev: PointerEvent) => {
      const hit = document.elementFromPoint(ev.clientX, ev.clientY)
      const card = hit?.closest<HTMLElement>('[data-board-index]')
      const col = hit?.closest<HTMLElement>('[data-board-col]')
      const scroller = col?.querySelector<HTMLElement>('[data-board-scroll]')
      if (scroller) {
        const rect = scroller.getBoundingClientRect()
        if (ev.clientY < rect.top + 28) scroller.scrollTop -= 14
        else if (ev.clientY > rect.bottom - 28) scroller.scrollTop += 14
      }
      const board = document.querySelector<HTMLElement>('[data-board-x]')
      if (board) {
        const rect = board.getBoundingClientRect()
        if (ev.clientX < rect.left + 36) board.scrollLeft -= 16
        else if (ev.clientX > rect.right - 36) board.scrollLeft += 16
      }
      if (!col) {
        rememberDrop(null)
        return
      }
      const column = col.dataset.boardCol || ''
      if (card && card.closest('[data-board-col]') === col) {
        const rect = card.getBoundingClientRect()
        const after = ev.clientY > rect.top + rect.height / 2
        rememberDrop({ column, index: Number(card.dataset.boardIndex) + (after ? 1 : 0) })
      } else {
        rememberDrop({ column, index: col.querySelectorAll('[data-board-index]').length })
      }
    }
    const scrollBoard = (ev: PointerEvent) => {
      const column = handle.closest<HTMLElement>('[data-board-col]')
      const scroller = column?.querySelector<HTMLElement>('[data-board-scroll]')
      const board = document.querySelector<HTMLElement>('[data-board-x]')
      if (scroller) scroller.scrollTop -= ev.clientY - lastY
      if (board) board.scrollLeft -= ev.clientX - lastX
      lastX = ev.clientX
      lastY = ev.clientY
    }
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - startX
      const dy = ev.clientY - startY
      if (gesture === 'pending') {
        if (Math.hypot(dx, dy) < 8) return
        gesture = 'scroll'
        window.clearTimeout(holdTimer)
      }
      if (gesture === 'scroll') {
        ev.preventDefault()
        scrollBoard(ev)
        return
      }
      if (!started) {
        if (Math.hypot(dx, dy) < 8) return
        started = true
        window.getSelection()?.removeAllRanges()
        try {
          handle.setPointerCapture(pointerId)
        } catch {
          /* 포인터를 붙잡지 못해도 놓는 위치는 따라간다 */
        }
        setDraggingId(id)
      }
      ev.preventDefault()
      place(ev)
    }
    const end = () => {
      window.clearTimeout(holdTimer)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      const target = dropRef.current
      rememberDrop(null)
      setDraggingId(null)
      if (started || gesture === 'scroll') skipClick.current = true
      if (!started || !target) return
      if (mode === 'group') onMoveGroup(id, target.column, target.index)
      else onMoveDate(id, target.column, target.index)
    }
    window.addEventListener('pointermove', move, { passive: false })
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  }

  return (
    <div className={styles.boardScreen} role="dialog" aria-modal="true" aria-label="작업진행판" data-board-dragging={draggingId ? '1' : undefined}>
      <header className={styles.boardBar}>
        <div className={styles.boardLead}>
          <div className={styles.boardTitleLine}>
            <h1 className={styles.boardTitle}>작업진행판</h1>
            <span className={styles.boardSub}>태블릿 · 작업대 전광판 모드</span>
          </div>
          <div className={styles.boardStats}>
            <div className={styles.boardStat}><span>전체</span><strong>{orders.length}</strong></div>
            <div className={`${styles.boardStat} ${todayCount > 0 ? styles.boardStatToday : styles.boardStatQuiet}`}><span>오늘 출고</span><strong>{todayCount}</strong></div>
            <div className={`${styles.boardStat} ${styles.boardStatTomorrow}`}><span>내일 출고</span><strong>{tomorrowCount}</strong></div>
            <div className={styles.boardStat}><span>이후 출고</span><strong>{laterCount}</strong></div>
          </div>
        </div>
        <div className={styles.boardTools}>
          <div className={styles.boardModes} role="tablist" aria-label="진행판 보기">
            <button type="button" role="tab" aria-selected={mode === 'group'} className={mode === 'group' ? styles.boardModeOn : styles.boardMode} onClick={() => setMode('group')}>그룹별</button>
            <button type="button" role="tab" aria-selected={mode === 'date'} className={mode === 'date' ? styles.boardModeOn : styles.boardMode} onClick={() => setMode('date')}>출고일별</button>
          </div>
          <div className={styles.boardActions}>
            <button type="button" className={styles.boardRefresh} onClick={onRefresh} disabled={refreshing}>
              {refreshing ? '불러오는 중' : '새로고침'}
            </button>
            <button type="button" className={styles.boardClose} onClick={onClose}>닫기</button>
          </div>
        </div>
      </header>
      {moveError ? <p className={styles.boardMoveError} role="status">{moveError}</p> : null}
      <div className={styles.progressBoard} data-board-x="">
        {columns.map(column => (
          <section
            key={column.id}
            className={`${styles.progressColumn} ${drop?.column === column.id ? styles.progressColumnDrop : ''}`}
            data-theme={columnTheme(column.title, column.id, column.tone)}
            data-board-col={column.id}
          >
            <header className={styles.boardColHead}>
              <div className={styles.boardColTitle}>
                <span className={styles.boardColBar} />
                <h2>{column.title}</h2>
              </div>
              <span className={styles.boardColCount}>{column.items.length}</span>
            </header>
            <div className={styles.progressCards} data-board-scroll="">
              {column.items.length === 0 ? <p className={styles.progressEmpty}>현재 비어 있는 목록입니다</p> : null}
              {column.items.map((item, index) => {
                const due = boardDue(item)
                const open = openId === item.id
                const before = drop?.column === column.id && drop.index === index
                const summary = cardSummary(item)
                const alert = due.urgent || shipBucket(item, today, tomorrow) === 'today'
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`${styles.progressCard} ${alert ? styles.progressCardAlert : ''} ${draggingId === item.id ? styles.progressCardDragging : ''} ${before ? styles.progressCardBefore : ''}`}
                    data-board-index={index}
                    aria-expanded={open}
                    onPointerDown={event => startCardDrag(event, item.id)}
                    onContextMenu={event => event.preventDefault()}
                    onClick={() => {
                      if (skipClick.current) {
                        skipClick.current = false
                        return
                      }
                      setOpenId(current => current === item.id ? null : item.id)
                    }}
                  >
                    <span className={styles.progressTop}>
                      <strong>{item.ordererName || '(주문자 없음)'}</strong>
                      <span className={due.urgent ? styles.progressDueUrgent : styles.progressDue}>{due.text}</span>
                    </span>
                    <span className={styles.progressSummary}>{summary || '추가 메모 없음'}</span>
                    <span className={styles.progressMarks}>
                      {cardPills(item, due.urgent).map(pill => (
                        <em key={pill.kind + pill.label} data-kind={pill.kind}>{pill.label}</em>
                      ))}
                    </span>
                    {open ? (
                      <BoardDetail item={item} onProof={onProof} onEdit={onEdit} />
                    ) : null}
                  </button>
                )
              })}
              {drop?.column === column.id && drop.index === column.items.length ? <div className={styles.progressDropEnd} /> : null}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}
