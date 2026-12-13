import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { dateFromKey, dateKeyFromDate, deliveryView, formatKoreanDate, formatOrderText, orderWrittenAt, scheduledDueDay } from './lib/orderFormat'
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
  const groups = new Map<string, OrderListItem[]>()
  orders.forEach(item => {
    const key = shipDayKey(item)
    const bucket = key === '' ? 'none' : key <= today ? 'today' : key
    const list = groups.get(bucket) || []
    list.push(item)
    groups.set(bucket, list)
  })
  const keys = [...groups.keys()].sort((a, b) => {
    if (a === 'today') return -1
    if (b === 'today') return 1
    if (a === 'none') return 1
    if (b === 'none') return -1
    return a < b ? -1 : 1
  })
  if (keys.length === 0) {
    return [{ id: 'today', title: '오늘 출고', tone: '4', items: [] }]
  }
  return keys.map(key => ({
    id: key,
    title: key === 'today' ? '오늘 출고' : key === tomorrow ? '내일 출고' : key === 'none' ? '날짜 없음' : formatKoreanDate(dateFromKey(key) ?? new Date()).replace(/^\d{4}년\s*/, ''),
    tone: key === 'today' ? '4' : key === tomorrow ? '6' : key === 'none' ? '1' : '2',
    items: groups.get(key) ?? [],
  }))
}

export function ProgressBoard({
  orders,
  lists,
}: {
  orders: OrderListItem[]
  lists: OrderListDef[]
}) {
  const [mode, setMode] = useState<'group' | 'date'>('group')
  const [openId, setOpenId] = useState<string | null>(null)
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

  return (
    <div className={styles.progressWrap}>
      <div className={styles.boardStats}>
        <div className={styles.boardStat}><span>전체 작업</span><strong>{orders.length}</strong></div>
        <div className={`${styles.boardStat} ${styles.boardStatToday}`}><span>오늘 출고</span><strong>{todayCount}</strong></div>
        <div className={styles.boardStat}><span>내일 출고</span><strong>{tomorrowCount}</strong></div>
        <div className={styles.boardStat}><span>이후 출고</span><strong>{laterCount}</strong></div>
      </div>
      <div className={styles.boardModes} role="tablist" aria-label="진행판 보기">
        <button type="button" className={mode === 'group' ? styles.boardModeOn : styles.boardMode} onClick={() => setMode('group')}>그룹별</button>
        <button type="button" className={mode === 'date' ? styles.boardModeOn : styles.boardMode} onClick={() => setMode('date')}>출고일별</button>
      </div>
      <div className={styles.progressBoard}>
        {columns.map(column => (
          <section key={column.id} className={styles.progressColumn} data-tone={column.tone}>
            <div className={styles.laneHead}>
              <h2 className={styles.laneTitle}>{column.title}</h2>
            </div>
            <p className={styles.progressCount}>{column.items.length}건</p>
            {column.items.length === 0 ? <p className={styles.progressEmpty}>비어 있음</p> : null}
            {column.items.map(item => {
              const due = dueLineOf(item)
              const open = openId === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  className={styles.progressCard}
                  aria-expanded={open}
                  onClick={() => setOpenId(current => current === item.id ? null : item.id)}
                >
                  <span className={due.urgent ? styles.orderListDueUrgent : styles.progressDue}>{due.text}</span>
                  <strong>{item.ordererName || '(주문자 없음)'}</strong>
                  <span>{item.orderProduct}</span>
                  <span className={styles.progressMarks}>
                    {item.taxInvoice ? <em>세금</em> : null}
                    {item.quick ? <em>퀵</em> : null}
                    {item.parcel ? <em>택배</em> : null}
                    {item.visitPickup ? <em>방문</em> : null}
                  </span>
                  {open ? (
                    <pre className={styles.progressDetail} onClick={event => event.stopPropagation()}>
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
                  ) : <span className={styles.progressMore}>세부 내용 보기</span>}
                </button>
              )
            })}
          </section>
        ))}
      </div>
    </div>
  )
}
