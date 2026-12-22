import { useEffect, useRef, useState } from 'react'
import {
  PURCHASE_STATUS_LABEL,
  checkPhrase,
  pendingCount,
  undoCheck,
  markChecked,
  type CheckRequest,
  type PurchaseStatus,
  type StockTabAlert,
} from './lib/inventoryChecks'
import {
  addDays,
  averageCycleDays,
  averageDeliveryDays,
  formatWon,
  isDelayed,
  safeHttpUrl,
  supplierRollup,
  todayKey,
  visibleMaterials,
  type MaterialOrder,
  type StockView,
} from './lib/inventoryOps'
import {
  applyInventoryQty,
  applyInventoryStatus,
  cancelInventoryOrder,
  deleteItem,
  newStockId,
  placeInventoryOrder,
  receiveInventoryOrder,
  setInventoryExpectedAt,
  saveItemBundle,
  saveRequest,
  type ActionResult,
  type InventorySnapshot,
  type StockGroup,
  type StockItem,
  type SyncResult,
} from './lib/inventorySync'
import { InventoryAdmin, ItemEditor, blankItem } from './InventoryAdmin'
import { TshirtStockPanel } from './TshirtStockPanel'
import styles from './App.module.css'

export function stockTabLabel(alert: StockTabAlert): string {
  return alert.count > 0 ? `재고 (${alert.count})` : '재고'
}

export function ShopNav({
  alert,
  current,
  syncState,
  onOrders,
  onStock,
}: {
  alert: StockTabAlert
  current: 'orders' | 'stock'
  syncState: 'off' | 'checking' | 'on' | 'error'
  onOrders: () => void
  onStock: () => void
}) {
  const stockClass =
    alert.tone === 'urgent' ? styles.shopTabUrgent : alert.tone === 'reserved' ? styles.shopTabReserved : current === 'stock' ? styles.shopTabOn : styles.shopTab
  const syncClass = syncState === 'on' ? styles.syncBadge : syncState === 'error' ? styles.syncBadgeError : styles.syncBadgeOff
  const syncText =
    syncState === 'on'
      ? 'PC·폰 동기화 연결됨'
      : syncState === 'checking'
        ? '서버 연결 확인 중'
        : syncState === 'error'
          ? '서버에 연결되지 않음'
          : '로컬만 (동기화 안 됨)'
  return (
    <div className={styles.shopNav} role="tablist" aria-label="화면">
      <button type="button" className={current === 'orders' ? styles.shopTabOn : styles.shopTab} onClick={onOrders}>
        발주서
      </button>
      <p className={`${styles.shopSync} ${syncClass}`}>{syncText}</p>
      <button type="button" className={stockClass} onClick={onStock}>
        {stockTabLabel(alert)}
      </button>
    </div>
  )
}

type Lens = 'all' | 'group' | 'supplier' | 'category' | 'status'
const DEFAULT_GROUP_KEY = 'bubupop.inventory.defaultGroup'
function readDefaultGroup() {
  try { return localStorage.getItem(DEFAULT_GROUP_KEY) || '' } catch { return '' }
}
function koreanDate(value: string | null) {
  if (!value) return '—'
  const date = new Date(value.length === 10 ? `${value}T00:00:00+09:00` : value)
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul' }) : '—'
}


export function InventoryView({
  snapshot,
  groupId,
  focusItemId,
  onGroup,
  onFocusItem,
  onChanged,
  onOrders,
  pendingChecks = 0,
  onRetryChecks,
  syncLabel = '',
}: {
  snapshot: InventorySnapshot
  groupId: string
  focusItemId: string | null
  onGroup: (groupId: string) => void
  onFocusItem: (itemId: string) => void
  onChanged: () => void
  onOrders: () => void
  pendingChecks?: number
  onRetryChecks?: () => void
  syncLabel?: string
}) {
  const [notice, setNotice] = useState('')
  const [lens, setLens] = useState<Lens>(groupId ? 'group' : 'all')
  const [supplierId, setSupplierId] = useState(snapshot.suppliers.find(row => row.active)?.id ?? '')
  const [categoryId, setCategoryId] = useState(snapshot.categories.find(row => row.active)?.id ?? '')
  const [statusFilter, setStatusFilter] = useState<PurchaseStatus>('order_now')
  const [showEnough, setShowEnough] = useState(Boolean(groupId))
  const [editingItem, setEditingItem] = useState<StockItem | null>(null)
  const [requestsOpen, setRequestsOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [defaultGroup, setDefaultGroup] = useState(readDefaultGroup)
  const activeGroups = snapshot.groups.filter(group => group.active)
  const validGroup = activeGroups.some(group => group.id === groupId) ? groupId : ''
  const activeSuppliers = snapshot.suppliers.filter(row => row.active)
  const activeCategories = snapshot.categories.filter(row => row.active)
  const pendingTotal = pendingCount(snapshot.requests)

  useEffect(() => {
    if (!activeSuppliers.some(row => row.id === supplierId)) setSupplierId(activeSuppliers[0]?.id ?? '')
    if (!activeCategories.some(row => row.id === categoryId)) setCategoryId(activeCategories[0]?.id ?? '')
  }, [snapshot.suppliers, snapshot.categories, supplierId, categoryId])

  const openedFromHash = useRef(false)
  useEffect(() => {
    if (openedFromHash.current) return
    openedFromHash.current = true
    const match = window.location.hash.match(/^#stock\/group\/([^/?#]+)/)
    if (!match && !groupId && !defaultGroup) return
    let selected = groupId || defaultGroup
    if (match) { try { selected = decodeURIComponent(match[1]) } catch { selected = '' } }
    if (!selected) return
    onGroup(selected)
    setLens('group')
    setShowEnough(true)
  }, [onGroup, groupId, defaultGroup])

  useEffect(() => {
    if (lens !== 'group' || !validGroup) return
    const next = `#stock/group/${encodeURIComponent(groupId)}`
    if (window.location.hash !== next) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${next}`)
    }
  }, [lens, groupId, validGroup])

  useEffect(() => {
    if (!focusItemId) return
    document.getElementById(`stock-item-${focusItemId}`)?.scrollIntoView({ block: 'center' })
  }, [focusItemId, lens])

  useEffect(() => {
    if (lens === 'group') setShowEnough(true)
  }, [lens, groupId])

  const report = (result: SyncResult | ActionResult, okText = '') => {
    if (typeof result !== 'string') {
      if (result.result === 'ok' || result.result === 'duplicate') {
        setNotice(result.result === 'duplicate' ? result.message : (result.message || okText))
        onChanged()
        return
      }
      setNotice(result.message)
      return
    }
    if (result === 'missing') {
      setNotice('재고 표가 아직 없습니다. Supabase에서 supabase-inventory-checks.sql 을 한 번 실행해 주세요.')
      return
    }
    if (result === 'error') {
      setNotice('재고를 저장하지 못했습니다. 다시 눌러 주세요.')
      return
    }
    setNotice(okText)
    onChanged()
  }

  const chooseLens = (next: Lens) => {
    setLens(next)
    if (next !== 'group') {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#stock`)
    }
  }

  const openStatus = (status: PurchaseStatus) => {
    setStatusFilter(status)
    chooseLens('status')
  }

  const openRequests = () => {
    chooseLens('all')
    setRequestsOpen(true)
    window.setTimeout(() => document.getElementById('stock-requests')?.scrollIntoView({ block: 'start' }), 50)
  }

  const view: StockView = lens === 'group'
    ? (validGroup ? { kind: 'group', id: validGroup } : { kind: 'all' })
    : lens === 'supplier'
      ? { kind: 'supplier', id: supplierId }
      : lens === 'category'
        ? { kind: 'category', id: categoryId }
        : lens === 'status'
          ? { kind: 'status', status: statusFilter }
          : { kind: 'all' }
  const ranked = visibleMaterials(snapshot.items, view).filter(item => {
    const text = query.trim().toLocaleLowerCase('ko')
    if (!text) return true
    return `${item.name} ${item.spec}`.toLocaleLowerCase('ko').includes(text)
  })
  const belowMinimum = (item: StockItem) => item.manageMode === 'quantity' && item.qty != null && item.minQty != null && item.qty <= item.minQty
  const urgent = ranked.filter(item => item.purchaseStatus !== 'enough' || belowMinimum(item))
  const enough = ranked.filter(item => item.purchaseStatus === 'enough' && !belowMinimum(item))
  const lowCount = snapshot.items.filter(item => belowMinimum(item) && item.purchaseStatus !== 'ordering' && item.purchaseStatus !== 'order_now').length
  const showFold = lens !== 'status' || statusFilter !== 'enough'
  const orderNowCount = new Set(snapshot.items.filter(item => item.purchaseStatus === 'order_now').map(item => item.id)).size
  const nextCount = new Set(snapshot.items.filter(item => item.purchaseStatus === 'order_reserved').map(item => item.id)).size
  const orderingCount = new Set(snapshot.items.filter(item => item.purchaseStatus === 'ordering').map(item => item.id)).size
  const pending = snapshot.requests.filter(row => row.status === 'pending' && (lens !== 'group' || !validGroup || row.groupId === validGroup))
  const checked = snapshot.requests.filter(row => row.status === 'checked' && (lens !== 'group' || !validGroup || row.groupId === validGroup))
  const supplier = activeSuppliers.find(row => row.id === supplierId)
  const rollup = supplier ? supplierRollup(snapshot.items, supplier.id) : null
  const supplierOrders = supplier
    ? snapshot.orders.filter(order => order.supplierId === supplier.id && order.status !== 'cancelled')
    : []
  const cycle = averageCycleDays(supplierOrders)
  const delivery = averageDeliveryDays(supplierOrders)
  const supplierLink = supplier ? safeHttpUrl(supplier.url) : null
  const allQuiet = orderNowCount === 0 && nextCount === 0 && orderingCount === 0 && pendingTotal === 0 && lowCount === 0 && !snapshot.error && !snapshot.missing && !snapshot.authExpired && Boolean(syncLabel) && !syncLabel.includes('실패') && !syncLabel.includes('없습니다')

  const saveMaster = async (item: StockItem) => {
    const previous = snapshot.items.find(row => row.id === item.id) ?? null
    const result = await saveItemBundle(item, previous)
    if (result.result !== 'ok' && result.result !== 'duplicate') {
      setNotice(result.message)
      if (result.message.includes('설명은 저장')) onChanged()
      return
    }
    report('ok')
    setEditingItem(null)
  }

  return (
    <div className={`${styles.wrapper} ${styles.stockPage}`}>
      <header className={styles.stockTop}>
        <div className={styles.stockTopRow}>
          <button type="button" className={styles.stockBack} onClick={onOrders}>← 발주서로</button>
          <div className={styles.stockTopActions}>
            <button
              type="button"
              className={styles.stockPrimaryBtn}
              onClick={() => setEditingItem(blankItem(lens === 'group' && validGroup ? validGroup : ''))}
            >
              자재 추가
            </button>
            <button type="button" className={styles.stockIconBtn} onClick={() => setSettingsOpen(true)} aria-label="재고 설정">
              ⚙
            </button>
          </div>
        </div>
        <div className={styles.stockTitleRow}>
          <h1 className={styles.stockTitle}>재고 관리</h1>
          {syncLabel ? <p className={styles.stockSync}>{syncLabel}</p> : null}
        </div>
      </header>

      <section className={styles.stockMetricGrid} aria-label="재고 현황">
        <button type="button" className={`${styles.stockMetric} ${styles.stockMetricUrgent} ${orderNowCount === 0 ? styles.stockMetricQuiet : ''}`} onClick={() => openStatus('order_now')}>
          <span className={styles.stockMetricLabel}>바로 주문</span>
          <strong className={styles.stockMetricValue}>{orderNowCount}</strong>
        </button>
        <button type="button" className={`${styles.stockMetric} ${styles.stockMetricSoon} ${nextCount === 0 ? styles.stockMetricQuiet : ''}`} onClick={() => openStatus('order_reserved')}>
          <span className={styles.stockMetricLabel}>다음 달 초 주문</span>
          <strong className={styles.stockMetricValue}>{nextCount}</strong>
        </button>
        <button type="button" className={`${styles.stockMetric} ${styles.stockMetricOrdering} ${orderingCount === 0 ? styles.stockMetricQuiet : ''}`} onClick={() => openStatus('ordering')}>
          <span className={styles.stockMetricLabel}>발주중</span>
          <strong className={styles.stockMetricValue}>{orderingCount}</strong>
        </button>
        <button type="button" className={`${styles.stockMetric} ${styles.stockMetricRequest} ${pendingTotal === 0 ? styles.stockMetricQuiet : ''}`} onClick={openRequests}>
          <span className={styles.stockMetricLabel}>미확인 요청</span>
          <strong className={styles.stockMetricValue}>{pendingTotal}</strong>
        </button>
      </section>

      {allQuiet ? <p className={styles.stockOkLine}>지금 급한 재고 작업은 없습니다.</p> : null}
      {lowCount > 0 ? <p className={styles.stockLowWarning}>최소 재고 이하 {lowCount}개 · 실제 주문 상태를 확인해 주세요.</p> : null}
      {snapshot.localOnly ? <p className={styles.stockHint}>이 브라우저에만 재고가 저장됩니다.</p> : null}
      {snapshot.missing ? <p className={styles.stockHint}>재고 표가 아직 없습니다. Supabase에서 supabase-inventory-checks.sql 을 한 번 실행해 주세요.</p> : null}
      {notice ? <p className={styles.stockHint}>{notice}</p> : null}
      <TshirtStockPanel />
      {pendingChecks > 0 ? (
        <p className={styles.stockHint}>
          재고 확인 요청 {pendingChecks}건이 서버에 전달되지 않았습니다.
          <button type="button" className={styles.ledgerMonthBtn} onClick={onRetryChecks}>다시 시도</button>
        </p>
      ) : null}

      <div className={styles.stockTools}>
        <input
          className={styles.stockSearch}
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder="자재명·규격 검색"
          aria-label="자재명·규격 검색"
        />
        <div className={styles.stockTabs} role="tablist" aria-label="조회 방식">
          <button type="button" className={lens === 'all' ? styles.stockTabOn : styles.stockTab} onClick={() => chooseLens('all')}>전체</button>
          <button type="button" className={lens === 'group' ? styles.stockTabOn : styles.stockTab} onClick={() => chooseLens('group')}>장비별</button>
          <button type="button" className={lens === 'supplier' ? styles.stockTabOn : styles.stockTab} onClick={() => chooseLens('supplier')}>구매처별</button>
          <button type="button" className={lens === 'category' ? styles.stockTabOn : styles.stockTab} onClick={() => chooseLens('category')}>카테고리별</button>
          <button type="button" className={lens === 'status' ? styles.stockTabOn : styles.stockTab} onClick={() => chooseLens('status')}>발주 상태별</button>
        </div>
      </div>

      {lens === 'group' ? (
        <div className={styles.stockChips}>
          <button type="button" className={!validGroup ? styles.stockChipOn : styles.stockChip} onClick={() => { onGroup(''); window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#stock`) }}>전체 장비</button>
          {activeGroups.length === 0 ? <p className={styles.stockHint}>설정에서 장비 그룹을 추가할 수 있습니다.</p> : null}
          {activeGroups.map(group => (
            <button
              key={group.id}
              type="button"
              className={groupId === group.id ? styles.stockChipOn : styles.stockChip}
              style={group.color && groupId !== group.id ? { borderColor: group.color } : undefined}
              onClick={() => onGroup(group.id)}
            >
              {group.icon ? `${group.icon} ` : ''}{group.name}
            </button>
          ))}
        </div>
      ) : null}
      {lens === 'group' && validGroup ? (
        <div className={styles.stockInline}>
          <button type="button" className={styles.ledgerMonthBtn} onClick={() => {
            const next = defaultGroup === validGroup ? '' : validGroup
            try { if (next) localStorage.setItem(DEFAULT_GROUP_KEY, next); else localStorage.removeItem(DEFAULT_GROUP_KEY); setDefaultGroup(next) } catch { setNotice('이 기기에 기본 그룹을 저장하지 못했습니다.') }
          }}>{defaultGroup === validGroup ? '이 기기 기본 그룹 해제' : '이 기기의 기본 그룹으로 설정'}</button>
        </div>
      ) : null}
      {lens === 'supplier' ? (
        <div className={styles.stockChips}>
          {activeSuppliers.map(row => (
            <button key={row.id} type="button" className={supplierId === row.id ? styles.stockChipOn : styles.stockChip} onClick={() => setSupplierId(row.id)}>
              {row.name}
            </button>
          ))}
        </div>
      ) : null}
      {lens === 'category' ? (
        <div className={styles.stockChips}>
          {activeCategories.map(row => (
            <button key={row.id} type="button" className={categoryId === row.id ? styles.stockChipOn : styles.stockChip} onClick={() => setCategoryId(row.id)}>
              {row.name}
            </button>
          ))}
        </div>
      ) : null}
      {lens === 'status' ? (
        <div className={styles.stockChips}>
          {(Object.keys(PURCHASE_STATUS_LABEL) as PurchaseStatus[]).map(status => (
            <button key={status} type="button" className={statusFilter === status ? styles.stockChipOn : styles.stockChip} onClick={() => setStatusFilter(status)}>
              {PURCHASE_STATUS_LABEL[status]}
            </button>
          ))}
        </div>
      ) : null}

      {lens === 'supplier' && supplier && rollup ? (
        <section className={styles.stockInfoCard}>
          <h2 className={styles.stockSectionTitle}>{supplier.name}</h2>
          <p className={styles.stockHint}>
            바로 주문 {rollup.orderNow.length} · 다음 달 {rollup.nextMonth.length} · 발주중 {rollup.ordering.length}
            {' · '}예상 {rollup.estimatedAmount == null ? '단가 없음' : formatWon(rollup.estimatedAmount)}
          </p>
          <p className={styles.stockHint}>
            구매처 전체 발주 간격 {cycle == null ? '-' : `${cycle}일`} · 평균 배송 {delivery == null ? '-' : `${delivery}일`}
          </p>
          {supplierLink ? <a className={styles.stockLink} href={supplierLink} target="_blank" rel="noreferrer">구매처 링크</a> : null}
        </section>
      ) : null}
      {lens === 'group' && groupId && !validGroup && activeGroups.length > 0 ? (
        <p className={styles.stockHint}>선택한 그룹이 없어 전체 자재를 표시합니다.</p>
      ) : null}

      <section className={styles.stockSection}>
        <div className={styles.stockHead}>
          <h2 className={styles.stockSectionTitle}>자재 목록</h2>
          <span className={styles.stockMeta}>{ranked.length}개</span>
        </div>
        {editingItem ? (
          <div className={styles.stockSettings} role="dialog" aria-modal="true" aria-label="자재 등록 및 수정"><div className={styles.stockSettingsPanel}>
          <ItemEditor key={editingItem.id}
            item={editingItem}
            groups={snapshot.groups}
            suppliers={snapshot.suppliers}
            categories={snapshot.categories}
            onClose={() => setEditingItem(null)}
            onSave={item => void saveMaster(item)}
          />
          {notice ? <p role="status" className={styles.stockHint}>{notice}</p> : null}
          </div></div>
        ) : null}
        {ranked.length === 0 ? (
          <div className={styles.stockEmpty}>
            <p>{query.trim() ? '검색 결과가 없습니다.' : '이 화면의 자재가 없습니다.'}</p>
            {query.trim() ? (
              <p className={styles.stockHint}>다른 검색어를 입력해 주세요.</p>
            ) : (
              <button
                type="button"
                className={styles.stockPrimaryBtn}
                onClick={() => setEditingItem(blankItem(lens === 'group' && validGroup ? validGroup : ''))}
              >
                자재 추가
              </button>
            )}
          </div>
        ) : null}
        <ul className={`${styles.stockList} ${styles.stockListCompact}`}>
          {urgent.map(item => (
            <ItemCard
              key={item.id}
              item={item}
              snapshot={snapshot}
              focused={focusItemId === item.id}
              onEdit={() => setEditingItem(item)}
              onDone={report}
            />
          ))}
        </ul>
        {showFold && enough.length > 0 && !query.trim() ? (
          <button type="button" className={styles.stockFold} onClick={() => setShowEnough(open => !open)}>
            {(showEnough || Boolean(query.trim())) ? '충분한 자재 접기' : `충분한 자재 ${enough.length}개 보기`}
          </button>
        ) : null}
        {(!showFold || showEnough || Boolean(query.trim())) && enough.length > 0 ? (
          <ul className={`${styles.stockList} ${styles.stockListCompact}`}>
            {enough.map(item => (
              <ItemCard key={item.id} item={item} snapshot={snapshot} focused={focusItemId === item.id} onEdit={() => setEditingItem(item)} onDone={report} />
            ))}
          </ul>
        ) : null}
      </section>

      <section id="stock-requests" className={styles.stockSection}>
        <button type="button" className={styles.stockFold} onClick={() => setRequestsOpen(open => !open)}>
          {requestsOpen ? '미확인 요청 접기' : `미확인 요청 ${pending.length}건`}
        </button>
        {requestsOpen ? (
          <>
            {pending.length === 0 ? <p className={styles.stockHint}>미확인 요청이 없습니다. 확인완료는 수량을 빼지 않습니다.</p> : null}
            {pending.map(row => (
              <RequestCard key={row.id} row={row} groups={snapshot.groups} items={snapshot.items} onChanged={onChanged} onGroup={id => { onGroup(id); setLens('group'); setShowEnough(true) }} onFocusItem={onFocusItem} onFail={setNotice} />
            ))}
            {checked.length > 0 ? <h3 className={styles.stockSub}>확인한 요청</h3> : null}
            {checked.map(row => (
              <RequestCard key={row.id} row={row} groups={snapshot.groups} items={snapshot.items} onChanged={onChanged} onGroup={id => { onGroup(id); setLens('group'); setShowEnough(true) }} onFocusItem={onFocusItem} onFail={setNotice} />
            ))}
          </>
        ) : null}
      </section>

      <InventoryAdmin
        snapshot={snapshot}
        onChanged={onChanged}
        onNotice={setNotice}
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  )
}

function ItemCard({
  item,
  snapshot,
  focused,
  onEdit,
  onDone,
}: {
  item: StockItem
  snapshot: InventorySnapshot
  focused: boolean
  onEdit: () => void
  onDone: (result: SyncResult | ActionResult, okText?: string) => void
}) {
  const [amount, setAmount] = useState('')
  const [orderQty, setOrderQty] = useState(item.orderQty == null ? '' : String(item.orderQty))
  const [expectedAt, setExpectedAt] = useState('')
  const [ordering, setOrdering] = useState(false)
  const [busy, setBusy] = useState(false)
  const [detailOpen, setDetailOpen] = useState(false)
  const [rowOpen, setRowOpen] = useState(focused)
  useEffect(() => {
    if (focused) setRowOpen(true)
  }, [focused])
  const supplier = snapshot.suppliers.find(row => row.id === item.supplierId)
  const category = snapshot.categories.find(row => row.id === item.categoryId)
  const groups = snapshot.groups.filter(group => item.groupIds.includes(group.id))
  const openOrders = snapshot.orders.filter(order => order.itemId === item.id && (order.status === 'ordered' || order.status === 'partial'))
  const latest = snapshot.logs.find(log => log.itemId === item.id)
  const itemOrders = snapshot.orders.filter(order => order.itemId === item.id).sort((a,b) => Date.parse(b.orderedAt) - Date.parse(a.orderedAt))
  const validOrders = itemOrders.filter(order => order.status !== 'cancelled' && Number.isFinite(Date.parse(order.orderedAt)))
  const cycleDays = averageCycleDays(validOrders)
  const deliveryDays = averageDeliveryDays(validOrders)
  const lastOrder = validOrders[0]
  const predicted = lastOrder && cycleDays != null ? new Date(Date.parse(lastOrder.orderedAt) + Math.round(cycleDays) * 86400000).toISOString() : null
  const pricedOrders = validOrders.filter(order => order.unitPrice != null)
  const previousPrice = pricedOrders[1]?.unitPrice
  const lastPrice = pricedOrders[0]?.unitPrice
  const priceChange = previousPrice != null && previousPrice > 0 && lastPrice != null ? (lastPrice - previousPrice) / previousPrice * 100 : null
  const tone = item.purchaseStatus === 'order_now' ? styles.stockUrgent : item.purchaseStatus === 'order_reserved' ? styles.stockSoon : item.purchaseStatus === 'ordering' ? styles.stockOrdering : ''
  const run = async (work: () => Promise<SyncResult | ActionResult>) => {
    if (busy) return
    setBusy(true)
    try {
      onDone(await work())
    } finally {
      setBusy(false)
    }
  }
  const statusButtons: PurchaseStatus[] = item.manageMode === 'status'
    ? ['order_now', 'order_reserved', 'enough']
    : ['order_now', 'order_reserved', 'enough', 'ordering']
  return (
    <li id={`stock-item-${item.id}`} className={`${focused ? styles.stockItemFocus : styles.stockItem} ${styles.stockItemCompact} ${tone}`.trim()}>
      <div className={styles.stockCompactRow}>
        <div className={styles.stockCompactMain}>
          <strong className={styles.stockItemName}>{item.name}</strong>
          <p className={styles.stockMeta}>
            {[
              item.spec,
              groups.map(group => group.name).join(', ') || '그룹 없음',
              item.manageMode === 'quantity' && item.minQty != null ? `최소 ${item.minQty}${item.unit}` : '',
              item.manageMode === 'quantity' && item.qty != null && item.minQty != null && item.qty <= item.minQty ? '최소 이하' : '',
            ].filter(Boolean).join(' · ')}
          </p>
        </div>
        {item.manageMode === 'quantity' ? (
          <div className={styles.stockCompactQty}>
            <button type="button" className={styles.stockQtyBtn} disabled={busy} onClick={() => void run(() => applyInventoryQty(item.id, { kind: 'delta', delta: -1 }, qtyKey(item, 'delta', '-1')))}>-</button>
            <div className={styles.stockQtyValue}>
              <strong>{item.qty == null ? '미입력' : `${item.qty}${item.unit || '개'}`}</strong>
            </div>
            <button type="button" className={styles.stockQtyBtn} disabled={busy} onClick={() => void run(() => applyInventoryQty(item.id, { kind: 'delta', delta: 1 }, qtyKey(item, 'delta', '1')))}>+</button>
          </div>
        ) : <div className={styles.stockCompactQty} aria-hidden="true" />}
        <span className={styles.stockBadge}>{PURCHASE_STATUS_LABEL[item.purchaseStatus]}</span>
        <button
          type="button"
          className={styles.stockItemArrow}
          aria-expanded={rowOpen}
          aria-label={rowOpen ? `${item.name} 접기` : `${item.name} 열기`}
          onClick={() => setRowOpen(open => !open)}
        >
          <span aria-hidden="true">{rowOpen ? '▾' : '▸'}</span>
        </button>
      </div>

      {rowOpen ? (
        <>
      {item.manageMode === 'quantity' && item.qty != null && item.minQty != null && item.qty <= item.minQty ? (
        <p className={styles.stockLowWarning}>
          {item.purchaseStatus === 'order_reserved'
            ? '최소 재고 기준 이하 (예약 유지)'
            : item.purchaseStatus === 'ordering'
              ? '최소 재고 기준 이하 (발주중 유지)'
              : '최소 재고 기준 이하'}
        </p>
      ) : null}

      <details className={styles.stockDisclosure}>
        <summary>재고 상태 변경</summary>
      <div className={styles.stockStatusRow}>
        {statusButtons.map(status => (
          <button
            key={status}
            type="button"
            className={item.purchaseStatus === status ? styles.choiceOn : styles.choiceBtn}
            disabled={busy}
            onClick={() => void run(() => applyInventoryStatus(item.id, status, `status|${item.id}|${status}|${item.updatedAt}`))}
          >
            {PURCHASE_STATUS_LABEL[status]}
          </button>
        ))}
        {item.manageMode === 'quantity' ? (
          <button
            type="button"
            className={item.purchaseStatus === 'checked' ? styles.choiceOn : styles.choiceBtn}
            disabled={busy}
            onClick={() => void run(() => applyInventoryStatus(item.id, 'checked', `status|${item.id}|checked|${item.updatedAt}`))}
          >
            확인완료
          </button>
        ) : (
          <button
            type="button"
            className={item.purchaseStatus === 'checked' ? styles.choiceOn : styles.choiceBtn}
            disabled={busy}
            onClick={() => void run(() => applyInventoryStatus(item.id, 'checked', `status|${item.id}|checked|${item.updatedAt}`))}
          >
            확인완료
          </button>
        )}
      </div></details>

      {openOrders.map(order => (
        <OrderActions key={order.id} order={order} busy={busy} onRun={run} />
      ))}
      {openOrders.length === 0 ? (
        ordering ? (
          <form
            className={styles.stockInline}
            onSubmit={event => {
              event.preventDefault()
              const qty = Number(orderQty)
              if (!orderQty.trim() || !Number.isFinite(qty) || qty <= 0) return
              const price = item.unitPrice
              void run(async () => {
                const result = await placeInventoryOrder({
                  itemId: item.id,
                  supplierId: item.supplierId,
                  supplierName: supplier?.name ?? '',
                  qty,
                  unitPrice: price,
                  expectedAt: expectedAt || null,
                  note: '',
                  orderId: newStockId('ord'),
                  requestKey: `place|${item.id}|${item.updatedAt}`,
                })
                if (result.result === 'ok') setOrdering(false)
                return result
              })
            }}
          >
            <input className={styles.input} inputMode="decimal" value={orderQty} onChange={event => setOrderQty(event.target.value)} placeholder="발주 수량" aria-label="발주 수량" />
            <input className={styles.input} type="date" value={expectedAt} onChange={event => setExpectedAt(event.target.value)} aria-label="도착 예정일" />
            <button type="submit" className={styles.pdfBtn} disabled={busy}>발주완료</button>
            <button type="button" className={styles.ledgerMonthBtn} onClick={() => setOrdering(false)}>닫기</button>
          </form>
        ) : (
          <div className={styles.stockInline}>
            <button
              type="button"
              className={styles.pdfBtn}
              onClick={() => {
                const days = item.leadDays ?? supplier?.leadDays
                setExpectedAt(days == null ? '' : addDays(days))
                setOrdering(true)
              }}
            >
              발주하기
            </button>
            <button type="button" className={styles.ledgerMonthBtn} onClick={onEdit}>수정</button>
            <button type="button" className={styles.stockTextBtn} onClick={() => setDetailOpen(open => !open)}>
              {detailOpen ? '간단히' : '상세보기'}
            </button>
          </div>
        )
      ) : (
        <div className={styles.stockInline}>
          <button type="button" className={styles.ledgerMonthBtn} onClick={onEdit}>수정</button>
          <button type="button" className={styles.stockTextBtn} onClick={() => setDetailOpen(open => !open)}>
            {detailOpen ? '간단히' : '상세보기'}
          </button>
        </div>
      )}

      {detailOpen ? (
        <div className={styles.stockDetail}>
          <p className={styles.stockMeta}>
            {[category?.name, supplier?.name, item.location, item.unitPrice == null ? '' : formatWon(item.unitPrice)].filter(Boolean).join(' · ') || '추가 정보 없음'}
          </p>
          {item.memo ? <p className={styles.stockMeta}>{item.memo}</p> : null}
          <h3 className={styles.stockSectionTitle}>구매 패턴</h3>
          <div className={styles.stockPatternGrid}>
            {[
              ['최근 주문일', koreanDate(lastOrder?.orderedAt ?? null)],
              ['평균 주문 간격', cycleDays == null ? '기록 2건 이상 필요' : `${cycleDays}일`],
              ['평균 배송 기간', deliveryDays == null ? '입고 기록 필요' : `${deliveryDays}일`],
              ['다음 예상 주문일', koreanDate(predicted)],
              ['직접 지정한 발주 예정일', koreanDate(item.nextOrderDate)],
              ['최근 기록 단가', lastPrice == null ? '미기록' : formatWon(lastPrice)],
              ['이전 기록 대비', priceChange == null ? '비교 자료 부족' : `${priceChange > 0 ? '+' : ''}${priceChange.toFixed(1)}%`],
              ['최근 발주 수량', lastOrder ? `${lastOrder.qtyOrdered}${item.unit}` : '—'],
            ].map(([label,value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}
          </div>
          <p className={styles.stockHint}>현재 불러온 발주 이력 기준 · 취소 제외. 예상일은 참고값이며 재고 상태나 예약일을 자동 변경하지 않습니다.</p>
          <h3 className={styles.stockSectionTitle}>최근 발주 이력</h3>
          {itemOrders.length === 0 ? <p className={styles.stockHint}>아직 발주 기록이 없습니다.</p> : itemOrders.slice(0, 5).map(order => <div key={order.id} className={styles.stockHistoryRow}>
            <strong>{koreanDate(order.orderedAt)} · {order.supplierName || '구매처 없음'}</strong>
            <span>발주 {order.qtyOrdered} / 입고 {order.qtyReceived} · 단가 {order.unitPrice == null ? '미기록' : formatWon(order.unitPrice)}</span>
            <span>입고일 {koreanDate(order.receivedAt)} · {({ordered:'발주중',partial:'부분 입고',received:'입고 완료',cancelled:'취소'})[order.status]}</span>
          </div>)}
          {latest ? <p className={styles.stockMeta}>최근 변경 {latest.beforeQty ?? '없음'} → {latest.afterQty ?? '없음'}</p> : null}
          {item.lastCheckedAt ? <p className={styles.stockMeta}>확인 {item.lastCheckedAt.slice(0, 10)}</p> : null}
          {item.manageMode === 'quantity' ? (
            <div className={styles.stockInline}>
              <input className={styles.input} inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} placeholder="수량" aria-label={`${item.name} 수량`} />
              <button type="button" className={styles.ledgerMonthBtn} disabled={busy} onClick={() => void run(() => applyParsed(item, amount, 'set'))}>직접 수정</button>
              <button type="button" className={styles.ledgerMonthBtn} disabled={busy} onClick={() => void run(() => applyParsed(item, amount, 'stocktake'))}>실사</button>
              <button type="button" className={styles.ledgerMonthBtn} disabled={busy} onClick={() => void run(() => applyParsed(item, amount, 'in'))}>입고</button>
              <button type="button" className={styles.ledgerMonthBtn} disabled={busy} onClick={() => void run(() => applyParsed(item, amount, 'out'))}>출고</button>
              <button type="button" className={styles.ledgerMonthBtn} disabled={busy} onClick={() => void run(() => applyParsed(item, amount, 'correct'))}>정정</button>
            </div>
          ) : null}
          <button
            type="button"
            className={styles.ledgerRemoveBtn}
            onClick={() => {
              if (!window.confirm(`${item.name} 자재를 지울까요? 발주 이력과 확인 이력은 남습니다.`)) return
              void run(() => deleteItem(item.id))
            }}
          >
            삭제
          </button>
        </div>
      ) : null}
        </>
      ) : null}
    </li>
  )
}

function applyParsed(item: StockItem, raw: string, kind: 'set' | 'stocktake' | 'in' | 'out' | 'correct') {
  const qty = Number(raw)
  if (!raw.trim() || !Number.isFinite(qty)) {
    return Promise.resolve({ result: 'error' as const, message: '수량을 숫자로 입력해 주세요. 빈칸은 0으로 넣지 않습니다.' })
  }
  return applyInventoryQty(item.id, { kind, qty }, qtyKey(item, kind, raw.trim()))
}

function qtyKey(item: StockItem, kind: string, amount: string): string {
  return `qty|${item.id}|${kind}|${amount}|${item.qty ?? ''}|${item.updatedAt}`
}

function OrderActions({
  order,
  busy,
  onRun,
}: {
  order: MaterialOrder
  busy: boolean
  onRun: (work: () => Promise<SyncResult | ActionResult>) => Promise<void>
}) {
  const remaining = order.qtyOrdered - order.qtyReceived
  const [qty, setQty] = useState(String(remaining))
  const [expected, setExpected] = useState((order.expectedAt || '').slice(0, 10))
  const delayed = isDelayed(order, todayKey())
  useEffect(() => {
    setExpected((order.expectedAt || '').slice(0, 10))
  }, [order.expectedAt])
  return (
    <div className={styles.stockOrderBox}>
      <p className={styles.stockMeta}>
        주문일 {koreanDate(order.orderedAt)} · 발주 {order.qtyOrdered} · 입고 {order.qtyReceived} · {order.status === 'partial' ? '일부 입고' : '발주중'}
        {order.expectedAt ? ` · 도착 ${order.expectedAt.slice(0, 10)}` : ''}
        {delayed ? ' · 지연' : ''}
      </p>
      <div className={styles.stockInline}>
        <input
          className={styles.input}
          type="date"
          value={expected}
          aria-label="도착일"
          onChange={event => {
            const next = event.target.value
            setExpected(next)
            void onRun(() => setInventoryExpectedAt(order.id, next || null))
          }}
        />
        <input className={styles.input} inputMode="decimal" value={qty} onChange={event => setQty(event.target.value)} aria-label="입고 수량" />
        <button
          type="button"
          className={styles.pdfBtn}
          disabled={busy}
          onClick={() => {
            const amount = Number(qty)
            if (!Number.isFinite(amount) || amount <= 0) return
            void onRun(() => receiveInventoryOrder(order.id, amount, `rcv|${order.id}|${amount}|${order.qtyReceived}`))
          }}
        >
          입고
        </button>
        <button type="button" className={styles.ledgerMonthBtn} disabled={busy} onClick={() => void onRun(() => receiveInventoryOrder(order.id, remaining, `rcv|${order.id}|${remaining}|${order.qtyReceived}`))}>
          나머지 입고
        </button>
        <button type="button" className={styles.ledgerRemoveBtn} disabled={busy} onClick={() => void onRun(() => cancelInventoryOrder(order.id, `cancel|${order.id}|${order.updatedAt}`))}>
          발주 취소
        </button>
      </div>
    </div>
  )
}

function RequestCard({
  row,
  groups,
  items,
  onChanged,
  onGroup,
  onFocusItem,
  onFail,
}: {
  row: CheckRequest
  groups: StockGroup[]
  items: StockItem[]
  onChanged: () => void
  onGroup: (groupId: string) => void
  onFocusItem: (itemId: string) => void
  onFail: (text: string) => void
}) {
  const [memo, setMemo] = useState(row.memo)
  useEffect(() => setMemo(row.memo), [row.memo, row.updatedAt])
  const save = async (next: CheckRequest) => {
    const result = await saveRequest(next)
    if (result !== 'ok') onFail(result === 'missing' ? '재고 표가 아직 없습니다.' : '확인 상태를 저장하지 못했습니다.')
    else onChanged()
  }
  const item = row.itemId ? items.find(entry => entry.id === row.itemId) : undefined
  return (
    <article className={styles.stockItem}>
      <strong className={styles.stockItemName}>{row.status === 'checked' ? checkPhrase(row).replace('재고 확인 필요', '재고 확인완료') : checkPhrase(row)}</strong>
      <p className={styles.stockMeta}>{groups.find(group => group.id === row.groupId)?.name || '그룹'}{item ? ` · ${item.name}` : ''}</p>
      <input className={styles.input} value={memo} onChange={event => setMemo(event.target.value)} placeholder="확인 메모" />
      <div className={styles.stockInline}>
        <button type="button" className={styles.ledgerMonthBtn} onClick={() => onGroup(row.groupId)}>그룹</button>
        {item ? <button type="button" className={styles.ledgerMonthBtn} onClick={() => { onGroup(row.groupId); onFocusItem(item.id) }}>자재</button> : null}
        {row.status === 'pending' ? (
          <button type="button" className={styles.pdfBtn} onClick={() => void save(markChecked(row, new Date().toISOString(), memo, null))}>확인완료</button>
        ) : (
          <button type="button" className={styles.ledgerMonthBtn} onClick={() => void save(undoCheck({ ...row, memo }, new Date().toISOString()))}>확인 취소</button>
        )}
        <button type="button" className={styles.ledgerMonthBtn} onClick={() => void save({ ...row, memo, updatedAt: new Date().toISOString() })}>메모 저장</button>
      </div>
    </article>
  )
}

export function OrderCheckList({
  rows,
  onSave,
  onOpenStock,
}: {
  rows: CheckRequest[]
  onSave: (row: CheckRequest) => void
  onOpenStock: (groupId: string, itemId: string | null) => void
}) {
  if (rows.length === 0) return null
  return (
    <div className={styles.orderChecks}>
      {rows.map(row => (
        <OrderCheckRow key={row.id} row={row} onSave={onSave} onOpenStock={onOpenStock} />
      ))}
    </div>
  )
}

function OrderCheckRow({
  row,
  onSave,
  onOpenStock,
}: {
  row: CheckRequest
  onSave: (row: CheckRequest) => void
  onOpenStock: (groupId: string, itemId: string | null) => void
}) {
  const [memo, setMemo] = useState(row.memo)
  useEffect(() => setMemo(row.memo), [row.memo, row.updatedAt])
  const phrase = row.status === 'checked' ? checkPhrase(row).replace('재고 확인 필요', '재고 확인완료') : checkPhrase(row)
  return (
    <div className={styles.orderCheck}>
      <p>{phrase}</p>
      <input className={styles.input} value={memo} onChange={event => setMemo(event.target.value)} placeholder="확인 메모" />
      <div className={styles.stockInline}>
        <button type="button" className={styles.ledgerMonthBtn} onClick={() => onOpenStock(row.groupId, null)}>그룹</button>
        {row.itemId ? <button type="button" className={styles.ledgerMonthBtn} onClick={() => onOpenStock(row.groupId, row.itemId)}>자재</button> : null}
        {row.status === 'pending' ? (
          <button type="button" className={styles.pdfBtn} onClick={() => onSave(markChecked(row, new Date().toISOString(), memo, null))}>확인완료</button>
        ) : (
          <button type="button" className={styles.ledgerMonthBtn} onClick={() => onSave(undoCheck({ ...row, memo }, new Date().toISOString()))}>확인 취소</button>
        )}
      </div>
    </div>
  )
}
