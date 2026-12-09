import { useEffect, useState } from 'react'
import { ORDER_TYPE_LABELS } from './lib/orderFormat'
import { explainRule, type CheckRule, type CheckTrigger, type PurchaseStatus } from './lib/inventoryChecks'
import {
  materialKey,
  safeHttpUrl,
  parseStockImport,
  previewImport,
  type Category,
  type ImportRow,
  type MaterialOrder,
  type StockLog,
  type Supplier,
} from './lib/inventoryOps'
import {
  applyInventoryQty,
  assignGroups,
  deleteGroup,
  deleteRule,
  loadMaterialOrders,
  loadStockLogs,
  mergeCategories,
  mergeGroups,
  mergeSuppliers,
  moveItemsToSupplier,
  newStockId,
  readBrowserStock,
  saveCategory,
  saveGroup,
  saveItem,
  saveRule,
  saveSupplier,
  type ActionResult,
  type InventorySnapshot,
  type StockGroup,
  type StockItem,
  type SyncResult,
} from './lib/inventorySync'
import type { OrderType } from './types'
import styles from './App.module.css'

const ICONS = ['', '🖨️', '👕', '📄', '🧴', '📦', '🧵']
const COLORS = ['', '#3d6b4f', '#9f1239', '#9a3412', '#1d4ed8', '#6b7280']

function finish(result: SyncResult | ActionResult, onNotice: (text: string) => void, onChanged: () => void, ok = '') {
  if (typeof result !== 'string') {
    if (result.result === 'ok' || result.result === 'duplicate') {
      onNotice(result.message || ok)
      onChanged()
      return
    }
    onNotice(result.message)
    return
  }
  if (result === 'missing') {
    onNotice('재고 표가 아직 없습니다. Supabase에서 supabase-inventory-checks.sql 을 한 번 실행해 주세요.')
    return
  }
  if (result === 'error') {
    onNotice('저장하지 못했습니다. 다시 눌러 주세요.')
    return
  }
  onNotice(ok)
  onChanged()
}

function downloadJson(filename: string, value: unknown) {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

async function moveSort<T extends { id: string; sortOrder: number; name: string; updatedAt: string }>(
  rows: T[],
  id: string,
  direction: -1 | 1,
  save: (row: T) => Promise<SyncResult>,
): Promise<SyncResult> {
  const ordered = [...rows].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ko'))
  const index = ordered.findIndex(row => row.id === id)
  const target = index + direction
  if (index < 0 || target < 0 || target >= ordered.length) return 'ok'
  const ranked = ordered.map((row, order) => ({ ...row, sortOrder: order }))
  const now = new Date().toISOString()
  const current = ranked[index]
  const other = ranked[target]
  const first = await save({ ...other, sortOrder: current.sortOrder, updatedAt: now })
  if (first !== 'ok') return first
  return save({ ...current, sortOrder: other.sortOrder, updatedAt: now })
}

export function blankItem(groupId: string): StockItem {
  const now = new Date().toISOString()
  return {
    id: newStockId('item'),
    name: '',
    spec: '',
    location: '',
    categoryId: null,
    groupIds: groupId ? [groupId] : [],
    supplierId: null,
    manageMode: 'quantity',
    qty: null,
    minQty: null,
    orderQty: null,
    unit: '',
    unitPrice: null,
    leadDays: null,
    nextOrderDate: null,
    lastCheckedAt: null,
    memo: '',
    purchaseStatus: 'enough',
    updatedAt: now,
  }
}

type AdminSection = 'groups' | 'suppliers' | 'categories' | 'rules' | 'history' | 'backup'

const ADMIN_MENU: { id: AdminSection; label: string; description: string; icon: string }[] = [
  { id: 'groups', label: '장비 그룹 관리', description: '장비별 그룹 등록·수정·통합', icon: '▤' },
  { id: 'suppliers', label: '구매처 관리', description: '거래처 연락처 및 구매 정보', icon: '▣' },
  { id: 'categories', label: '카테고리 관리', description: '자재 종류별 분류', icon: '▦' },
  { id: 'rules', label: '재고 확인 알림 설정', description: '발주서와 확인 요청 연동', icon: '◉' },
  { id: 'history', label: '발주 및 변경 이력', description: '구매·입고·재고 변경 기록', icon: '◷' },
  { id: 'backup', label: '백업 및 데이터 관리', description: '내보내기·가져오기', icon: '▧' },
]

export function InventoryAdmin({
  snapshot,
  onChanged,
  onNotice,
  open = false,
  onClose,
}: {
  snapshot: InventorySnapshot
  onChanged: () => void
  onNotice: (text: string) => void
  open?: boolean
  onClose?: () => void
}) {
  const [section, setSection] = useState<AdminSection | null>(null)
  useEffect(() => {
    if (!open) setSection(null)
  }, [open])
  if (!open) return null
  const title = section ? ADMIN_MENU.find(row => row.id === section)?.label ?? '설정' : '재고 설정'
  return (
    <div className={styles.stockSettings} role="dialog" aria-modal="true" aria-label="재고 설정">
      <div className={styles.stockSettingsPanel}>
        <div className={styles.stockSettingsHead}>
          {section ? <button
            type="button"
            className={styles.stockIconBtn}
            onClick={() => {
              if (section) setSection(null)
              else onClose?.()
            }}
            aria-label={section ? '설정 목록으로' : '설정 닫기'}
          >
            ←
          </button> : <span className={styles.stockHeaderSpacer} />}
          <h2 className={styles.stockSettingsTitle}>{title}</h2>
          <button type="button" className={styles.stockIconBtn} onClick={() => { setSection(null); onClose?.() }} aria-label="설정 닫기">
            ✕
          </button>
        </div>
        {!section ? (
          <div className={styles.stockSettingsMenu}>
            {ADMIN_MENU.map(row => (
              <button key={row.id} type="button" className={styles.stockSettingsMenuBtn} onClick={() => setSection(row.id)}>
                <span aria-hidden="true" className={styles.stockMenuIcon}>{row.icon}</span><span><strong>{row.label}</strong><small>{row.description}</small></span><span aria-hidden="true">›</span>
              </button>
            ))}
          </div>
        ) : (
          <div className={styles.stockSettingsBody}>
            {section === 'groups' ? (
              <>
                <GroupAdmin snapshot={snapshot} onChanged={onChanged} onNotice={onNotice} />
                <details className={styles.stockDisclosure}><summary>자재 일괄 이동 및 추가</summary><MaterialAssign snapshot={snapshot} onChanged={onChanged} onNotice={onNotice} /></details>
              </>
            ) : null}
            {section === 'suppliers' ? <SupplierAdmin snapshot={snapshot} onChanged={onChanged} onNotice={onNotice} /> : null}
            {section === 'categories' ? <CategoryAdmin snapshot={snapshot} onChanged={onChanged} onNotice={onNotice} /> : null}
            {section === 'rules' ? <RuleAdmin snapshot={snapshot} onChanged={onChanged} onNotice={onNotice} /> : null}
            {section === 'history' ? <HistoryAdmin snapshot={snapshot} onNotice={onNotice} /> : null}
            {section === 'backup' ? <BackupAdmin snapshot={snapshot} onChanged={onChanged} onNotice={onNotice} /> : null}
          </div>
        )}
      </div>
    </div>
  )
}

function GroupAdmin({ snapshot, onChanged, onNotice }: { snapshot: InventorySnapshot; onChanged: () => void; onNotice: (text: string) => void }) {
  const [name, setName] = useState('')
  const [editing, setEditing] = useState<StockGroup | null>(null)
  const [dropId, setDropId] = useState('')
  const [keepId, setKeepId] = useState('')
  const add = async () => {
    const trimmed = name.trim()
    if (!trimmed) return
    const now = new Date().toISOString()
    finish(await saveGroup({
      id: newStockId('grp'),
      name: trimmed,
      icon: '',
      color: '',
      sortOrder: snapshot.groups.length,
      active: true,
      createdAt: now,
      updatedAt: now,
    }), onNotice, onChanged)
    setName('')
  }
  return (
    <div className={styles.stockBlock}>
      <h3 className={styles.stockSub}>장비 그룹</h3>
      <div className={styles.stockInline}>
        <input className={styles.input} value={name} onChange={event => setName(event.target.value)} placeholder="그룹 이름" aria-label="그룹 이름" />
        <button type="button" className={styles.ledgerMonthBtn} onClick={() => void add()}>그룹 추가</button>
      </div>
      <ul className={styles.stockList}>
        {snapshot.groups.map(group => (
          <li key={group.id} className={styles.stockItem}>
            <strong>{group.icon} {group.name}{group.active ? '' : ' (사용 중지)'}</strong>
              <p className={styles.stockHint}>자재 {snapshot.items.filter(item => item.groupIds.includes(group.id)).length}개</p>
            <div className={styles.stockInline}>
              <button type="button" className={styles.ledgerMonthBtn} onClick={() => setEditing(group)}>수정</button>
              <button type="button" className={styles.ledgerMonthBtn} onClick={() => void moveSort(snapshot.groups, group.id, -1, saveGroup).then(result => finish(result, onNotice, onChanged))}>위로</button>
              <button type="button" className={styles.ledgerMonthBtn} onClick={() => void moveSort(snapshot.groups, group.id, 1, saveGroup).then(result => finish(result, onNotice, onChanged))}>아래로</button>
              <button type="button" className={styles.ledgerMonthBtn} onClick={() => void saveGroup({ ...group, active: !group.active, updatedAt: new Date().toISOString() }).then(result => finish(result, onNotice, onChanged))}>
                {group.active ? '사용 중지' : '사용 재개'}
              </button>
              <button
                type="button"
                className={styles.ledgerRemoveBtn}
                onClick={() => {
                  if (!window.confirm(`${group.name} 그룹을 지울까요? 자재, 수량, 발주 이력은 남고 연결만 풀어집니다. 알림 조건은 꺼집니다.`)) return
                  void deleteGroup(group.id).then(result => finish(result, onNotice, onChanged))
                }}
              >
                삭제
              </button>
            </div>
          </li>
        ))}
      </ul>
      {editing ? (
        <form
          className={styles.stockEditor}
          onSubmit={event => {
            event.preventDefault()
            if (!editing.name.trim()) return
            void saveGroup({ ...editing, name: editing.name.trim(), updatedAt: new Date().toISOString() }).then(result => {
              finish(result, onNotice, onChanged)
              if (result === 'ok') setEditing(null)
            })
          }}
        >
          <input className={styles.input} value={editing.name} onChange={event => setEditing({ ...editing, name: event.target.value })} aria-label="그룹 이름 수정" />
          <div className={styles.stockInline}>
            {ICONS.map(icon => (
              <button key={icon || 'none'} type="button" className={editing.icon === icon ? styles.choiceOn : styles.choiceBtn} onClick={() => setEditing({ ...editing, icon })}>
                {icon || '없음'}
              </button>
            ))}
          </div>
          <div className={styles.stockInline}>
            {COLORS.map(color => (
              <button key={color || 'plain'} type="button" className={editing.color === color ? styles.choiceOn : styles.choiceBtn} style={color ? { background: color, color: '#fff' } : undefined} onClick={() => setEditing({ ...editing, color })}>
                {color ? '색' : '기본'}
              </button>
            ))}
          </div>
          <div className={styles.stockInline}>
            <button type="submit" className={styles.pdfBtn}>그룹 저장</button>
            <button type="button" className={styles.ledgerMonthBtn} onClick={() => setEditing(null)}>닫기</button>
          </div>
        </form>
      ) : null}
      <details className={styles.stockDisclosure}><summary>그룹 통합</summary>
      <div className={styles.stockInline}>
        <select className={styles.select} value={dropId} onChange={event => setDropId(event.target.value)} aria-label="합칠 그룹">
          <option value="">합쳐 없앨 그룹</option>
          {snapshot.groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
        </select>
        <select className={styles.select} value={keepId} onChange={event => setKeepId(event.target.value)} aria-label="남길 그룹">
          <option value="">남길 그룹</option>
          {snapshot.groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
        </select>
        <button
          type="button"
          className={styles.ledgerMonthBtn}
          onClick={() => {
            if (!dropId || !keepId || dropId === keepId) {
              onNotice('서로 다른 두 그룹을 고르세요.')
              return
            }
            if (!window.confirm('자재 연결을 남길 그룹으로 옮기고, 없앨 그룹은 지웁니다. 수량과 발주 이력은 남습니다.')) return
            void mergeGroups(dropId, keepId).then(result => finish(result, onNotice, onChanged, '그룹을 합쳤습니다.'))
          }}
        >
          그룹 통합
        </button>
      </div></details>
    </div>
  )
}

function SupplierAdmin({ snapshot, onChanged, onNotice }: { snapshot: InventorySnapshot; onChanged: () => void; onNotice: (text: string) => void }) {
  const [editing, setEditing] = useState<Supplier | null>(null)
  const [dropId, setDropId] = useState('')
  const [keepId, setKeepId] = useState('')
  const start = () => {
    const now = new Date().toISOString()
    setEditing({
      id: newStockId('sup'),
      name: '',
      phone: '',
      contact: '',
      url: '',
      leadDays: null,
      memo: '',
      sortOrder: snapshot.suppliers.length,
      active: true,
      createdAt: now,
      updatedAt: now,
    })
  }
  return (
    <div className={styles.stockBlock}>
      <h3 className={styles.stockSub}>구매처</h3>
      <button type="button" className={styles.stockPrimaryBtn} onClick={start}>+ 구매처 추가</button>
      <ul className={styles.stockList}>
        {snapshot.suppliers.map(supplier => {
          const linked = snapshot.items.filter(item => item.supplierId === supplier.id)
          return (
            <li key={supplier.id} className={styles.stockItem}>
              <strong>{supplier.name}{supplier.active ? '' : ' (사용 중지)'}</strong>
              <p className={styles.stockHint}>{[supplier.contact, supplier.phone].filter(Boolean).join(' · ') || '연락처 없음'} · 자재 {linked.length}개</p>
              <p className={styles.stockMeta}>바로 주문 {linked.filter(item => item.purchaseStatus === 'order_now').length} · 발주중 {linked.filter(item => item.purchaseStatus === 'ordering').length}</p>
              {safeHttpUrl(supplier.url) ? <a className={styles.stockLink} href={safeHttpUrl(supplier.url)!} target="_blank" rel="noreferrer">구매 사이트 열기 ↗</a> : null}
              <div className={styles.stockInline}>
                <button type="button" className={styles.ledgerMonthBtn} onClick={() => setEditing(supplier)}>수정</button>
                <button type="button" className={styles.ledgerMonthBtn} onClick={() => void moveSort(snapshot.suppliers, supplier.id, -1, saveSupplier).then(result => finish(result, onNotice, onChanged))}>위로</button>
                <button type="button" className={styles.ledgerMonthBtn} onClick={() => void moveSort(snapshot.suppliers, supplier.id, 1, saveSupplier).then(result => finish(result, onNotice, onChanged))}>아래로</button>
                <button type="button" className={styles.ledgerMonthBtn} onClick={() => void saveSupplier({ ...supplier, active: !supplier.active, updatedAt: new Date().toISOString() }).then(result => finish(result, onNotice, onChanged))}>
                  {supplier.active ? '사용 중지' : '사용 재개'}
                </button>
              </div>
            </li>
          )
        })}
      </ul>
      {editing ? (
        <SupplierForm
          supplier={editing}
          linked={snapshot.items.filter(item => item.supplierId === editing.id)}
          onClose={() => setEditing(null)}
          onSave={async supplier => {
            if (!supplier.name.trim()) {
              onNotice('구매처 이름이 필요합니다.')
              return
            }
            const result = await saveSupplier({ ...supplier, name: supplier.name.trim(), updatedAt: new Date().toISOString() })
            finish(result, onNotice, onChanged, '구매처를 저장했습니다. 연결된 자재는 이 이름을 따릅니다. 지난 발주의 구매처명과 단가는 그대로입니다.')
            if (result === 'ok') setEditing(null)
          }}
        />
      ) : null}
      <details className={styles.stockDisclosure}><summary>구매처 통합</summary>
      <div className={styles.stockInline}>
        <select className={styles.select} value={dropId} onChange={event => setDropId(event.target.value)} aria-label="합칠 구매처">
          <option value="">합쳐 끌 구매처</option>
          {snapshot.suppliers.map(supplier => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
        </select>
        <select className={styles.select} value={keepId} onChange={event => setKeepId(event.target.value)} aria-label="남길 구매처">
          <option value="">남길 구매처</option>
          {snapshot.suppliers.map(supplier => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
        </select>
        <button
          type="button"
          className={styles.ledgerMonthBtn}
          onClick={() => {
            if (!dropId || !keepId || dropId === keepId) {
              onNotice('서로 다른 두 구매처를 고르세요.')
              return
            }
            void mergeSuppliers(dropId, keepId).then(result => finish(result, onNotice, onChanged, '구매처를 합쳤습니다. 지난 발주 기록의 이름은 바꾸지 않습니다.'))
          }}
        >
          구매처 통합
        </button>
      </div></details>
    </div>
  )
}

function SupplierForm({
  supplier,
  linked,
  onClose,
  onSave,
}: {
  supplier: Supplier
  linked: StockItem[]
  onClose: () => void
  onSave: (supplier: Supplier) => void
}) {
  const [draft, setDraft] = useState(supplier)
  const [lead, setLead] = useState(supplier.leadDays == null ? '' : String(supplier.leadDays))
  return (
    <form
      className={styles.stockEditor}
      onSubmit={event => {
        event.preventDefault()
        const days = readOptionalNumber(lead)
        if (!days.ok) return
        onSave({ ...draft, leadDays: days.value })
      }}
    >
      <h3 className={styles.stockSectionTitle}>{supplier.name ? '구매처 수정' : '구매처 추가'}</h3>
      <div className={styles.stockFormGrid}>
      <label className={styles.stockField}><span>구매처명 *</span><input className={styles.input} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} placeholder="구매처명" required /></label>
      <label className={styles.stockField}><span>연락처</span><input className={styles.input} value={draft.phone} onChange={event => setDraft({ ...draft, phone: event.target.value })} placeholder="연락처" /></label>
      <label className={styles.stockField}><span>담당자</span><input className={styles.input} value={draft.contact} onChange={event => setDraft({ ...draft, contact: event.target.value })} placeholder="담당자" /></label>
      <label className={styles.stockField}><span>구매 사이트 URL</span><input className={styles.input} value={draft.url} onChange={event => setDraft({ ...draft, url: event.target.value })} placeholder="구매 사이트 URL" /></label>
      <label className={styles.stockField}><span>기본 배송 소요일</span><input className={styles.input} inputMode="numeric" value={lead} onChange={event => setLead(event.target.value)} placeholder="기본 배송 소요일" /></label>
      <label className={styles.stockField}><span>메모</span><input className={styles.input} value={draft.memo} onChange={event => setDraft({ ...draft, memo: event.target.value })} placeholder="메모" /></label>
      </div>
      {linked.length > 0 ? <p className={styles.stockHint}>연결된 자재 {linked.map(item => item.name).join(', ')}</p> : null}
      <div className={styles.stockInline}>
        <button type="submit" className={styles.pdfBtn}>구매처 저장</button>
        <button type="button" className={styles.ledgerMonthBtn} onClick={onClose}>닫기</button>
      </div>
    </form>
  )
}

function CategoryAdmin({ snapshot, onChanged, onNotice }: { snapshot: InventorySnapshot; onChanged: () => void; onNotice: (text: string) => void }) {
  const [name, setName] = useState('')
  const [editing, setEditing] = useState<Category | null>(null)
  const [dropId, setDropId] = useState('')
  const [keepId, setKeepId] = useState('')
  return (
    <div className={styles.stockBlock}>
      <h3 className={styles.stockSub}>카테고리</h3>
      <div className={styles.stockInline}>
        <input className={styles.input} value={name} onChange={event => setName(event.target.value)} placeholder="카테고리 이름" aria-label="카테고리 이름" />
        <button
          type="button"
          className={styles.ledgerMonthBtn}
          onClick={() => {
            const trimmed = name.trim()
            if (!trimmed) return
            const now = new Date().toISOString()
            void saveCategory({ id: newStockId('cat'), name: trimmed, sortOrder: snapshot.categories.length, active: true, createdAt: now, updatedAt: now })
              .then(result => finish(result, onNotice, onChanged))
            setName('')
          }}
        >
          카테고리 추가
        </button>
      </div>
      <ul className={styles.stockList}>
        {snapshot.categories.map(category => (
          <li key={category.id} className={styles.stockItem}>
            <strong>{category.name}{category.active ? '' : ' (사용 중지)'}</strong>
            <p className={styles.stockHint}>자재 {snapshot.items.filter(item => item.categoryId === category.id).map(item => item.name).join(', ') || '없음'}</p>
            <div className={styles.stockInline}>
              <button type="button" className={styles.ledgerMonthBtn} onClick={() => setEditing(category)}>이름</button>
              <button type="button" className={styles.ledgerMonthBtn} onClick={() => void moveSort(snapshot.categories, category.id, -1, saveCategory).then(result => finish(result, onNotice, onChanged))}>위로</button>
              <button type="button" className={styles.ledgerMonthBtn} onClick={() => void moveSort(snapshot.categories, category.id, 1, saveCategory).then(result => finish(result, onNotice, onChanged))}>아래로</button>
              <button type="button" className={styles.ledgerMonthBtn} onClick={() => void saveCategory({ ...category, active: !category.active, updatedAt: new Date().toISOString() }).then(result => finish(result, onNotice, onChanged))}>
                {category.active ? '사용 중지' : '사용 재개'}
              </button>
            </div>
          </li>
        ))}
      </ul>
      {editing ? (
        <form
          className={styles.stockEditor}
          onSubmit={event => {
            event.preventDefault()
            if (!editing.name.trim()) return
            void saveCategory({ ...editing, name: editing.name.trim(), updatedAt: new Date().toISOString() }).then(result => {
              finish(result, onNotice, onChanged)
              if (result === 'ok') setEditing(null)
            })
          }}
        >
          <input className={styles.input} value={editing.name} onChange={event => setEditing({ ...editing, name: event.target.value })} aria-label="카테고리 이름 수정" />
          <div className={styles.stockInline}>
            <button type="submit" className={styles.pdfBtn}>카테고리 저장</button>
            <button type="button" className={styles.ledgerMonthBtn} onClick={() => setEditing(null)}>닫기</button>
          </div>
        </form>
      ) : null}
      <details className={styles.stockDisclosure}><summary>카테고리 통합</summary>
      <div className={styles.stockInline}>
        <select className={styles.select} value={dropId} onChange={event => setDropId(event.target.value)} aria-label="합칠 카테고리">
          <option value="">합쳐 끌 카테고리</option>
          {snapshot.categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
        </select>
        <select className={styles.select} value={keepId} onChange={event => setKeepId(event.target.value)} aria-label="남길 카테고리">
          <option value="">남길 카테고리</option>
          {snapshot.categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
        </select>
        <button
          type="button"
          className={styles.ledgerMonthBtn}
          onClick={() => {
            if (!dropId || !keepId || dropId === keepId) {
              onNotice('서로 다른 두 카테고리를 고르세요.')
              return
            }
            void mergeCategories(dropId, keepId).then(result => finish(result, onNotice, onChanged, '카테고리를 합쳤습니다.'))
          }}
        >
          카테고리 통합
        </button>
      </div></details>
    </div>
  )
}

function MaterialAssign({ snapshot, onChanged, onNotice }: { snapshot: InventorySnapshot; onChanged: () => void; onNotice: (text: string) => void }) {
  const [picked, setPicked] = useState<string[]>([])
  const [groupId, setGroupId] = useState('')
  const [supplierId, setSupplierId] = useState('')
  const toggle = (id: string) => setPicked(prev => (prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]))
  return (
    <div className={styles.stockBlock}>
      <h3 className={styles.stockSub}>자재 선택</h3>
      <p className={styles.stockHint}>추가: 기존 그룹 유지 · 이동: 기존 소속을 선택한 그룹으로 교체합니다.</p>
      <ul className={`${styles.stockList} ${styles.stockAdminList}`}>
        {snapshot.items.map(item => (
          <li key={item.id}>
            <label className={styles.stockHint}>
              <input type="checkbox" checked={picked.includes(item.id)} onChange={() => toggle(item.id)} /> {item.name} {item.spec}
            </label>
          </li>
        ))}
      </ul>
      <div className={styles.stockInline}>
        <select className={styles.select} value={groupId} onChange={event => setGroupId(event.target.value)} aria-label="이동할 그룹">
          <option value="">그룹</option>
          {snapshot.groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
        </select>
        <button type="button" className={styles.ledgerMonthBtn} onClick={() => groupId && picked.length && void assignGroups(picked, groupId, 'add').then(result => finish(result, onNotice, onChanged))}>그룹에 추가</button>
        <button type="button" className={styles.ledgerMonthBtn} onClick={() => groupId && picked.length && void assignGroups(picked, groupId, 'move').then(result => finish(result, onNotice, onChanged))}>그룹으로 이동</button>
      </div>
      <div className={styles.stockInline}>
        <select className={styles.select} value={supplierId} onChange={event => setSupplierId(event.target.value)} aria-label="이동할 구매처">
          <option value="">구매처</option>
          {snapshot.suppliers.map(supplier => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
        </select>
        <button type="button" className={styles.ledgerMonthBtn} onClick={() => supplierId && picked.length && void moveItemsToSupplier(picked, supplierId).then(result => finish(result, onNotice, onChanged))}>구매처로 이동</button>
      </div>
    </div>
  )
}

function RuleAdmin({ snapshot, onChanged, onNotice }: { snapshot: InventorySnapshot; onChanged: () => void; onNotice: (text: string) => void }) {
  const [editing, setEditing] = useState<CheckRule | null>(null)
  return (
    <div className={styles.stockBlock}>
      <h3 className={styles.stockSub}>발주서 알림 조건</h3>
      <p className={styles.stockHint}>발주서 줄에는 단위가 없습니다. 단위를 적은 조건은 그대로 두면 적용되지 않고, 숫자 비교는 여기서 직접 골라야 합니다.</p>
      <button
        type="button"
        className={styles.ledgerMonthBtn}
        onClick={() => {
          const now = new Date().toISOString()
          setEditing({
            id: newStockId('rule'),
            name: '',
            productId: 'tshirt',
            productKeyword: null,
            groupId: snapshot.groups[0]?.id || '',
            itemId: null,
            minimumQuantity: null,
            quantityUnit: null,
            unitMode: 'required',
            triggerEvent: 'save',
            isActive: true,
            createdAt: now,
            updatedAt: now,
          })
        }}
      >
        조건 추가
      </button>
      <ul className={styles.stockList}>
        {snapshot.rules.map(rule => (
          <li key={rule.id} className={styles.stockItem}>
            <strong>{rule.name || '이름 없음'}{rule.isActive ? '' : ' (사용 중지)'}</strong>
            <p className={styles.stockHint}>
              {rule.productId ? ORDER_TYPE_LABELS[rule.productId as OrderType] || rule.productId : `키워드 ${rule.productKeyword || ''}`}
              {' · '}
              {snapshot.groups.find(group => group.id === rule.groupId)?.name || '그룹 없음'}
              {rule.minimumQuantity == null ? '' : ` · ${rule.minimumQuantity}${rule.quantityUnit || ''} 이상`}
              {' · '}
              {rule.triggerEvent === 'save' ? '발주서 저장' : '작업 완료'}
            </p>
            <p className={styles.stockHint}>{explainRule(rule)}</p>
            <div className={styles.stockInline}>
              <button type="button" className={styles.ledgerMonthBtn} onClick={() => setEditing(rule)}>수정</button>
              <button
                type="button"
                className={styles.ledgerRemoveBtn}
                onClick={() => {
                  if (!window.confirm('이 알림 조건을 지울까요? 이미 생긴 확인 요청은 남습니다.')) return
                  void deleteRule(rule.id).then(result => finish(result, onNotice, onChanged))
                }}
              >
                삭제
              </button>
            </div>
          </li>
        ))}
      </ul>
      {editing ? (
        <RuleEditor
          rule={editing}
          groups={snapshot.groups}
          items={snapshot.items}
          onClose={() => setEditing(null)}
          onSave={async rule => {
            if (!rule.name.trim() || !rule.groupId || (!rule.productId && !rule.productKeyword?.trim())) {
              onNotice('조건 이름, 그룹, 품목 또는 키워드가 필요합니다.')
              return
            }
            const result = await saveRule({ ...rule, name: rule.name.trim(), updatedAt: new Date().toISOString() })
            finish(result, onNotice, onChanged)
            if (result === 'ok') setEditing(null)
          }}
        />
      ) : null}
    </div>
  )
}

function RuleEditor({
  rule,
  groups,
  items,
  onClose,
  onSave,
}: {
  rule: CheckRule
  groups: StockGroup[]
  items: StockItem[]
  onClose: () => void
  onSave: (rule: CheckRule) => void
}) {
  const [draft, setDraft] = useState(rule)
  const patch = (partial: Partial<CheckRule>) => setDraft(prev => ({ ...prev, ...partial }))
  const groupItems = items.filter(item => !draft.groupId || item.groupIds.includes(draft.groupId))
  return (
    <form className={styles.stockEditor} onSubmit={event => { event.preventDefault(); onSave(draft) }}>
      <input className={styles.input} value={draft.name} onChange={event => patch({ name: event.target.value })} placeholder="설정명" required />
      <select className={styles.select} value={draft.productId ?? ''} onChange={event => patch({ productId: event.target.value || null })}>
        <option value="">품목 id 없음, 키워드 사용</option>
        {(Object.keys(ORDER_TYPE_LABELS) as OrderType[]).map(type => <option key={type} value={type}>{ORDER_TYPE_LABELS[type]}</option>)}
      </select>
      <input className={styles.input} value={draft.productKeyword ?? ''} onChange={event => patch({ productKeyword: event.target.value || null })} placeholder="품목명 키워드" disabled={!!draft.productId} />
      <select className={styles.select} value={draft.groupId} onChange={event => patch({ groupId: event.target.value, itemId: null })}>
        <option value="">재고 그룹</option>
        {groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
      </select>
      <select className={styles.select} value={draft.itemId ?? ''} onChange={event => patch({ itemId: event.target.value || null })}>
        <option value="">특정 자재 없음</option>
        {groupItems.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      <input className={styles.input} inputMode="decimal" value={draft.minimumQuantity ?? ''} onChange={event => patch({ minimumQuantity: event.target.value.trim() ? Number(event.target.value) : null })} placeholder="최소 주문 수량, 비우면 모든 주문" />
      <input className={styles.input} value={draft.quantityUnit ?? ''} onChange={event => patch({ quantityUnit: event.target.value || null })} placeholder="수량 단위" />
      <select className={styles.select} value={draft.unitMode} onChange={event => patch({ unitMode: event.target.value === 'numeric' ? 'numeric' : 'required' })}>
        <option value="required">단위가 같아야 적용</option>
        <option value="numeric">단위가 없어도 숫자만 비교</option>
      </select>
      <p className={styles.stockHint}>{explainRule(draft)}</p>
      <select className={styles.select} value={draft.triggerEvent} onChange={event => patch({ triggerEvent: event.target.value as CheckTrigger })}>
        <option value="save">발주서 저장</option>
        <option value="complete">작업 완료</option>
      </select>
      <label className={styles.stockHint}>
        <input type="checkbox" checked={draft.isActive} onChange={event => patch({ isActive: event.target.checked })} /> 알림 사용
      </label>
      <div className={styles.stockInline}>
        <button type="submit" className={styles.pdfBtn}>조건 저장</button>
        <button type="button" className={styles.ledgerMonthBtn} onClick={onClose}>닫기</button>
      </div>
    </form>
  )
}

function HistoryAdmin({ snapshot, onNotice }: { snapshot: InventorySnapshot; onNotice: (text: string) => void }) {
  const [mode, setMode] = useState<'log' | 'order'>('log')
  const [itemId, setItemId] = useState('')
  const [kind, setKind] = useState('')
  const [status, setStatus] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [logs, setLogs] = useState<StockLog[]>([])
  const [orders, setOrders] = useState<MaterialOrder[]>([])
  const [hasMore, setHasMore] = useState(false)
  const load = async (append: boolean) => {
    const before = append ? (mode === 'log' ? logs[logs.length - 1]?.createdAt : orders[orders.length - 1]?.orderedAt) : undefined
    const query = { itemId, from, to, before, limit: 30, kind: mode === 'log' ? kind : undefined, status: mode === 'order' ? status : undefined }
    const result = mode === 'log' ? await loadStockLogs(query) : await loadMaterialOrders(query)
    if (result.message) onNotice(result.message)
    if (mode === 'log') setLogs(append ? [...logs, ...(result.rows as StockLog[])] : result.rows as StockLog[])
    else setOrders(append ? [...orders, ...(result.rows as MaterialOrder[])] : result.rows as MaterialOrder[])
    setHasMore(result.hasMore)
  }
  return (
    <div className={styles.stockBlock}>
      <h3 className={styles.stockSub}>이력</h3>
      <p className={styles.stockHint}>한 번에 30건씩 봅니다. 데이터베이스에는 전체 이력이 남습니다.</p>
      <div className={styles.stockInline}>
        <button type="button" className={mode === 'log' ? styles.choiceOn : styles.choiceBtn} onClick={() => setMode('log')}>변경 이력</button>
        <button type="button" className={mode === 'order' ? styles.choiceOn : styles.choiceBtn} onClick={() => setMode('order')}>발주·입고 이력</button>
      </div>
      <div className={styles.stockInline}>
        <select className={styles.select} value={itemId} onChange={event => setItemId(event.target.value)} aria-label="자재">
          <option value="">전체 자재</option>
          {snapshot.items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        {mode === 'log' ? (
          <select className={styles.select} value={kind} onChange={event => setKind(event.target.value)} aria-label="변경 유형">
            <option value="">모든 유형</option>
            <option value="in">입고</option>
            <option value="out">출고</option>
            <option value="stocktake">실사</option>
            <option value="correct">정정</option>
            <option value="set">직접 수정</option>
            <option value="delta">증감</option>
            <option value="receive">발주 입고</option>
            <option value="order">발주</option>
            <option value="cancel">발주 취소</option>
            <option value="status">상태</option>
            <option value="clear">수량 비움</option>
          </select>
        ) : (
          <select className={styles.select} value={status} onChange={event => setStatus(event.target.value)} aria-label="발주 상태">
            <option value="">모든 발주</option>
            <option value="ordered">발주중</option>
            <option value="partial">일부 입고</option>
            <option value="received">입고 완료</option>
            <option value="cancelled">취소</option>
          </select>
        )}
        <input className={styles.input} type="date" value={from} onChange={event => setFrom(event.target.value)} aria-label="시작일" />
        <input className={styles.input} type="date" value={to} onChange={event => setTo(event.target.value)} aria-label="종료일" />
        <button type="button" className={styles.ledgerMonthBtn} onClick={() => void load(false)}>조회</button>
      </div>
      <ul className={`${styles.stockList} ${styles.stockAdminList}`}>
        {mode === 'log' ? logs.map(row => (
          <li key={row.id} className={styles.stockHint}>{row.createdAt.slice(0, 16).replace('T', ' ')} · {snapshot.items.find(item => item.id === row.itemId)?.name || row.itemId} · {row.kind} · {row.beforeQty ?? '없음'} → {row.afterQty ?? '없음'}</li>
        )) : orders.map(row => (
          <li key={row.id} className={styles.stockHint}>{row.orderedAt.slice(0, 16).replace('T', ' ')} · {row.itemName} · {row.supplierName || '구매처 없음'} · {row.status} · {row.qtyReceived}/{row.qtyOrdered}{row.unitPrice == null ? '' : ` · ${row.unitPrice}`}</li>
        ))}
      </ul>
      {hasMore ? <button type="button" className={styles.ledgerMonthBtn} onClick={() => void load(true)}>더 보기</button> : null}
    </div>
  )
}

function BackupAdmin({ snapshot, onChanged, onNotice }: { snapshot: InventorySnapshot; onChanged: () => void; onNotice: (text: string) => void }) {
  const [backedUp, setBackedUp] = useState(false)
  const [preview, setPreview] = useState<{ fresh: ImportRow[]; duplicates: ImportRow[]; rejected: number } | null>(null)
  const [backupFile, setBackupFile] = useState<Record<string, unknown> | null>(null)
  const [includeDuplicates, setIncludeDuplicates] = useState(false)
  const backup = () => {
    downloadJson(`bubupop-inventory-${new Date().toISOString().slice(0, 10)}.json`, {
      kind: 'bubupop-inventory-backup',
      exportedAt: new Date().toISOString(),
      note: '발주서 orders 데이터는 포함하지 않습니다.',
      groups: snapshot.groups,
      items: snapshot.items,
      suppliers: snapshot.suppliers,
      categories: snapshot.categories,
      rules: snapshot.rules,
      orders: snapshot.orders,
      logs: snapshot.logs,
      requests: snapshot.requests,
    })
    setBackedUp(true)
    onNotice('재고 백업을 받았습니다. 발주서 데이터는 들어 있지 않습니다.')
  }
  const previewBrowser = (key: string, emptyText: string) => {
    const raw = readBrowserStock(key)
    if (raw == null) {
      onNotice(emptyText)
      return
    }
    void readFile(jsonFile(raw))
  }
  const readFile = async (file: File | undefined) => {
    if (!file) return
    try {
      const parsed = JSON.parse(await file.text()) as unknown
      const result = parseStockImport(parsed)
      if (result.error) {
        onNotice(result.error)
        setPreview(null)
        return
      }
      const split = previewImport(snapshot.items, result.rows)
      setPreview({ ...split, rejected: result.rejected })
      setBackupFile(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null)
      onNotice(`새 자재 ${split.fresh.length}개, 같은 이름·규격 ${split.duplicates.length}개${result.rejected ? `, 빠짐 ${result.rejected}개` : ''}`)
    } catch {
      onNotice('JSON 파일을 읽지 못했습니다.')
    }
  }
  const importRows = async (rows: ImportRow[]) => {
    if (!backedUp) {
      onNotice('가져오기 전에 현재 재고 백업을 받으세요.')
      return
    }
    let suppliers = snapshot.suppliers
    let categories = snapshot.categories
    let items = snapshot.items
    for (const row of rows) {
      const supplier = await ensureNamed(suppliers, row.supplierName, 'sup', saveSupplier, supplierBlank)
      if (supplier.result !== 'ok') {
        finish(supplier.result, onNotice, onChanged)
        return
      }
      suppliers = supplier.rows
      const category = await ensureNamed(categories, row.categoryName, 'cat', saveCategory, categoryBlank)
      if (category.result !== 'ok') {
        finish(category.result, onNotice, onChanged)
        return
      }
      categories = category.rows
      const match = items.find(item => materialKey(item.name, item.spec) === materialKey(row.name, row.spec))
      const now = new Date().toISOString()
      const base = match ?? blankItem('')
      const next: StockItem = {
        ...base,
        id: match?.id ?? newStockId('item'),
        name: row.name,
        spec: row.spec,
        unit: row.unit || base.unit,
        location: row.location || base.location,
        memo: row.memo || base.memo,
        minQty: row.minQty,
        supplierId: supplier.id ?? base.supplierId,
        categoryId: category.id ?? base.categoryId,
        lastCheckedAt: row.lastCheckedAt ?? base.lastCheckedAt,
        manageMode: row.manageMode,
        qty: match ? match.qty : null,
        updatedAt: now,
      }
      const saved = await saveItem(next)
      if (saved !== 'ok') {
        finish(saved, onNotice, onChanged)
        return
      }
      if (row.manageMode === 'quantity' && row.qty !== next.qty) {
        const applied = await applyInventoryQty(
          next.id,
          row.qty == null ? { kind: 'clear' } : { kind: 'correct', qty: row.qty },
          `import|${next.id}|${next.qty ?? ''}|${row.qty ?? ''}|${match?.updatedAt ?? 'new'}`,
        )
        if (applied.result === 'missing' || applied.result === 'error') {
          onNotice(applied.message)
          onChanged()
          return
        }
      }
      items = items.filter(item => item.id !== next.id).concat({ ...next, qty: row.manageMode === 'quantity' ? row.qty : next.qty })
    }
    onNotice('자재를 가져왔습니다. 변경 이력은 지우지 않았습니다.')
    onChanged()
  }
  return (
    <div className={styles.stockBlock}>
      <h3 className={styles.stockSub}>백업과 가져오기</h3>
      <p className={styles.stockHint}>재고 백업과 발주서 백업은 다릅니다. 이 버튼은 재고만 받고, 변경 이력을 통째로 지우는 기능은 없습니다.</p>
      <button type="button" className={styles.pdfBtn} onClick={backup}>현재 재고 백업</button>
      <button type="button" className={styles.ledgerMonthBtn} onClick={() => downloadJson('bubupop-materials.json', snapshot.items)}>자재 마스터 내보내기</button>
      <div className={styles.stockInline}>
        <button type="button" className={styles.ledgerMonthBtn} onClick={() => previewBrowser('bubupop-stock-v1', '이 브라우저에 예전 재고가 없습니다.')}>이 브라우저의 예전 재고 미리보기</button>
        <button type="button" className={styles.ledgerMonthBtn} onClick={() => previewBrowser('bubupop-inventory-v1', '이 브라우저에 저장된 재고가 없습니다.')}>이 브라우저의 재고 미리보기</button>
      </div>
      <input className={styles.input} type="file" accept="application/json" aria-label="재고 JSON" onChange={event => void readFile(event.target.files?.[0])} />
      {preview ? (
        <>
          <p className={styles.stockHint}>새 자재 {preview.fresh.length}개 · 중복 {preview.duplicates.length}개 · 이름 없음 {preview.rejected}개</p>
          <ul className={`${styles.stockList} ${styles.stockAdminList}`}>
            {preview.fresh.map(row => <li key={`new-${materialKey(row.name, row.spec)}`} className={styles.stockHint}>추가 {row.name} {row.spec} {row.qty ?? '수량 없음'}</li>)}
            {preview.duplicates.map(row => <li key={`dup-${materialKey(row.name, row.spec)}`} className={styles.stockHint}>중복 {row.name} {row.spec}</li>)}
          </ul>
          <label className={styles.stockHint}>
            <input type="checkbox" checked={includeDuplicates} onChange={event => setIncludeDuplicates(event.target.checked)} /> 같은 이름·규격의 수량도 반영
          </label>
          <button type="button" className={styles.pdfBtn} disabled={!backedUp} onClick={() => void importRows(includeDuplicates ? [...preview.fresh, ...preview.duplicates] : preview.fresh)}>
            미리보기 가져오기
          </button>
        </>
      ) : null}
      {backupFile?.kind === 'bubupop-inventory-backup' ? (
        <button type="button" className={styles.ledgerMonthBtn} disabled={!backedUp} onClick={() => void mergeBackup(backupFile, onNotice, onChanged)}>
          백업의 그룹·구매처·카테고리·자재 합치기
        </button>
      ) : null}
      {!backedUp ? <p className={styles.stockHint}>가져오기와 합치기는 현재 재고 백업을 받은 뒤에 열립니다.</p> : null}
    </div>
  )
}

function jsonFile(value: unknown): File | undefined {
  if (value == null) return undefined
  return new File([JSON.stringify(value)], 'browser-stock.json', { type: 'application/json' })
}

async function mergeBackup(file: Record<string, unknown>, onNotice: (text: string) => void, onChanged: () => void) {
  const groups = Array.isArray(file.groups) ? file.groups : []
  const suppliers = Array.isArray(file.suppliers) ? file.suppliers : []
  const categories = Array.isArray(file.categories) ? file.categories : []
  const items = Array.isArray(file.items) ? file.items : []
  const rules = Array.isArray(file.rules) ? file.rules : []
  for (const row of groups) {
    if (!row || typeof row !== 'object' || typeof (row as StockGroup).id !== 'string') continue
    const result = await saveGroup(row as StockGroup)
    if (result !== 'ok') {
      finish(result, onNotice, onChanged)
      return
    }
  }
  for (const row of suppliers) {
    if (!row || typeof row !== 'object' || typeof (row as Supplier).id !== 'string') continue
    const result = await saveSupplier(row as Supplier)
    if (result !== 'ok') {
      finish(result, onNotice, onChanged)
      return
    }
  }
  for (const row of categories) {
    if (!row || typeof row !== 'object' || typeof (row as Category).id !== 'string') continue
    const result = await saveCategory(row as Category)
    if (result !== 'ok') {
      finish(result, onNotice, onChanged)
      return
    }
  }
  for (const row of items) {
    const item = backupItem(row)
    if (!item) continue
    const result = await saveItem(item)
    if (result !== 'ok') {
      finish(result, onNotice, onChanged)
      return
    }
  }
  for (const row of rules) {
    if (!row || typeof row !== 'object' || typeof (row as CheckRule).id !== 'string') continue
    const rule = row as CheckRule
    const result = await saveRule({ ...rule, unitMode: rule.unitMode === 'numeric' ? 'numeric' : 'required' })
    if (result !== 'ok') {
      finish(result, onNotice, onChanged)
      return
    }
  }
  onNotice('백업 내용을 합쳤습니다. 발주 이력과 변경 이력은 바꾸지 않았고, 없는 자재도 지우지 않았습니다.')
  onChanged()
}

function backupItem(value: unknown): StockItem | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Partial<StockItem>
  if (typeof row.id !== 'string' || typeof row.name !== 'string' || !row.name.trim()) return null
  const statuses: PurchaseStatus[] = ['enough', 'order_now', 'order_reserved', 'ordering', 'checked']
  return {
    id: row.id,
    name: row.name,
    spec: row.spec ?? '',
    location: row.location ?? '',
    categoryId: row.categoryId ?? null,
    groupIds: Array.isArray(row.groupIds) ? row.groupIds.filter((id): id is string => typeof id === 'string') : [],
    supplierId: row.supplierId ?? null,
    manageMode: row.manageMode === 'status' ? 'status' : 'quantity',
    qty: typeof row.qty === 'number' ? row.qty : null,
    minQty: typeof row.minQty === 'number' ? row.minQty : null,
    orderQty: typeof row.orderQty === 'number' ? row.orderQty : null,
    unit: row.unit ?? '',
    unitPrice: typeof row.unitPrice === 'number' ? row.unitPrice : null,
    leadDays: typeof row.leadDays === 'number' ? row.leadDays : null,
    nextOrderDate: row.nextOrderDate ?? null,
    lastCheckedAt: row.lastCheckedAt ?? null,
    memo: row.memo ?? '',
    purchaseStatus: row.purchaseStatus && statuses.includes(row.purchaseStatus) ? row.purchaseStatus : 'enough',
    updatedAt: row.updatedAt || new Date().toISOString(),
  }
}

function supplierBlank(id: string, name: string, sortOrder: number): Supplier {
  const now = new Date().toISOString()
  return { id, name, phone: '', contact: '', url: '', leadDays: null, memo: '', sortOrder, active: true, createdAt: now, updatedAt: now }
}

function categoryBlank(id: string, name: string, sortOrder: number): Category {
  const now = new Date().toISOString()
  return { id, name, sortOrder, active: true, createdAt: now, updatedAt: now }
}

async function ensureNamed<T extends { id: string; name: string }>(
  rows: T[],
  name: string,
  prefix: string,
  save: (row: T) => Promise<SyncResult>,
  blank: (id: string, name: string, sortOrder: number) => T,
): Promise<{ result: SyncResult; rows: T[]; id: string | null }> {
  const trimmed = name.trim()
  if (!trimmed) return { result: 'ok', rows, id: null }
  const found = rows.find(row => row.name.toLocaleLowerCase('ko') === trimmed.toLocaleLowerCase('ko'))
  if (found) return { result: 'ok', rows, id: found.id }
  const created = blank(newStockId(prefix), trimmed, rows.length)
  const result = await save(created)
  if (result !== 'ok') return { result, rows, id: null }
  return { result, rows: [...rows, created], id: created.id }
}

function readOptionalNumber(value: string): { ok: true; value: number | null } | { ok: false } {
  const text = value.trim()
  if (!text) return { ok: true, value: null }
  const number = Number(text)
  if (!Number.isFinite(number)) return { ok: false }
  return { ok: true, value: number }
}

export function ItemEditor({
  item,
  groups,
  suppliers,
  categories,
  onClose,
  onSave,
}: {
  item: StockItem
  groups: StockGroup[]
  suppliers: Supplier[]
  categories: Category[]
  onClose: () => void
  onSave: (item: StockItem) => void
}) {
  const [draft, setDraft] = useState(item)
  const [numbers, setNumbers] = useState({
    qty: item.qty == null ? '' : String(item.qty),
    minQty: item.minQty == null ? '' : String(item.minQty),
    orderQty: item.orderQty == null ? '' : String(item.orderQty),
    unitPrice: item.unitPrice == null ? '' : String(item.unitPrice),
    leadDays: item.leadDays == null ? '' : String(item.leadDays),
  })
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState(false)
  const patch = (partial: Partial<StockItem>) => setDraft(prev => ({ ...prev, ...partial }))
  return (
    <form
      className={styles.stockEditor}
      onSubmit={event => {
        event.preventDefault()
        if (!draft.name.trim()) return
        const qty = readOptionalNumber(numbers.qty)
        const minQty = readOptionalNumber(numbers.minQty)
        const orderQty = readOptionalNumber(numbers.orderQty)
        const unitPrice = readOptionalNumber(numbers.unitPrice)
        const leadDays = readOptionalNumber(numbers.leadDays)
        if (!qty.ok || !minQty.ok || !orderQty.ok || !unitPrice.ok || !leadDays.ok) {
          setError('수량과 단가는 비우거나 숫자로 입력해 주세요. 빈칸은 0으로 저장하지 않습니다.')
          return
        }
        onSave({
          ...draft,
          name: draft.name.trim(),
          qty: draft.manageMode === 'quantity' ? qty.value : draft.qty,
          minQty: minQty.value,
          orderQty: orderQty.value,
          unitPrice: unitPrice.value,
          leadDays: leadDays.value,
          updatedAt: new Date().toISOString(),
        })
      }}
    >
      <div className={styles.stockSettingsHead}><h2 className={styles.stockSectionTitle}>{item.name ? '자재 수정' : '자재 추가'}</h2><button type="button" className={styles.stockIconBtn} onClick={onClose} aria-label="닫기">×</button></div>
      <p className={styles.stockHint}>자재명만 필수입니다. 수량·단가는 빈칸이면 미입력으로 저장됩니다.</p>
      <div className={styles.stockFormGrid}>
        <label className={styles.stockField}><span>자재명 *</span><input className={styles.input} value={draft.name} onChange={event => patch({ name: event.target.value })} placeholder="자재명" required /></label>
        <label className={styles.stockField}><span>규격</span><input className={styles.input} value={draft.spec} onChange={event => patch({ spec: event.target.value })} placeholder="규격" /></label>
        <label className={styles.stockField}><span>단위</span><input className={styles.input} value={draft.unit} onChange={event => patch({ unit: event.target.value })} placeholder="단위" /></label>
        <label className={styles.stockField}><span>구매처</span><select className={styles.select} value={draft.supplierId ?? ''} onChange={event => patch({ supplierId: event.target.value || null })}>
        <option value="">구매처 없음</option>
        {suppliers.map(supplier => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
      </select></label>
      </div>
      <fieldset className={styles.stockFieldset}><legend>소속 장비 그룹 (복수 선택)</legend><div className={styles.stockStatusRow}>
        {groups.length === 0 ? <p className={styles.stockHint}>등록된 그룹이 없습니다. 그룹 없이 저장할 수 있습니다.</p> : groups.filter(group => group.active || draft.groupIds.includes(group.id)).map(group => <label key={group.id} className={styles.stockGroupChoice}><input type="checkbox" checked={draft.groupIds.includes(group.id)} onChange={event => patch({groupIds: event.target.checked ? [...draft.groupIds, group.id] : draft.groupIds.filter(id => id !== group.id)})} />{group.name}</label>)}
      </div></fieldset>
      <fieldset className={styles.stockFieldset}><legend>관리 방식</legend><div className={styles.stockStatusRow}>
        <button type="button" className={draft.manageMode === 'quantity' ? styles.stockTabOn : styles.stockTab} onClick={() => patch({manageMode:'quantity'})}>수량 관리</button>
        <button type="button" className={draft.manageMode === 'status' ? styles.stockTabOn : styles.stockTab} onClick={() => patch({manageMode:'status'})}>상태 관리</button>
      </div><p className={styles.stockHint}>{draft.manageMode === 'quantity' ? '실제 재고 수량을 관리합니다.' : '수량 대신 부족 여부를 관리합니다.'}</p></fieldset>
      {draft.manageMode === 'quantity' ? <div className={styles.stockFormGrid}>
        <label className={styles.stockField}><span>현재 수량</span><input className={styles.input} inputMode="decimal" value={numbers.qty} onChange={event => setNumbers(prev => ({ ...prev, qty: event.target.value }))} placeholder="현재 수량" aria-label="현재 수량" /></label>
        <label className={styles.stockField}><span>최소 재고 수량</span><input className={styles.input} inputMode="decimal" value={numbers.minQty} onChange={event => setNumbers(prev => ({ ...prev, minQty: event.target.value }))} placeholder="최소 재고 수량" /></label>
      </div> : null}
      <details className={styles.stockDisclosure} open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}><summary>상세 정보 (선택)</summary><div className={styles.stockFormGrid}>
        <label className={styles.stockField}><span>카테고리</span><select className={styles.select} value={draft.categoryId ?? ''} onChange={event => patch({ categoryId: event.target.value || null })}>
        <option value="">카테고리 없음</option>
        {categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
      </select></label>
        <label className={styles.stockField}><span>보관 위치</span><input className={styles.input} value={draft.location} onChange={event => patch({ location: event.target.value })} placeholder="보관 위치" /></label>
        <label className={styles.stockField}><span>기본 발주 수량</span><input className={styles.input} inputMode="decimal" value={numbers.orderQty} onChange={event => setNumbers(prev => ({ ...prev, orderQty: event.target.value }))} placeholder="기본 발주 수량" /></label>
        <label className={styles.stockField}><span>구매 단가 (원)</span><input className={styles.input} inputMode="decimal" value={numbers.unitPrice} onChange={event => setNumbers(prev => ({ ...prev, unitPrice: event.target.value }))} placeholder="구매 단가" /></label>
        <label className={styles.stockField}><span>배송 소요일 (일)</span><input className={styles.input} inputMode="numeric" value={numbers.leadDays} onChange={event => setNumbers(prev => ({ ...prev, leadDays: event.target.value }))} placeholder="배송 소요일" /></label>
        <label className={styles.stockField}><span>직접 지정한 발주 예정일</span><input className={styles.input} type="date" value={draft.nextOrderDate ?? ''} onChange={event => patch({ nextOrderDate: event.target.value || null })} aria-label="발주 예정일" /></label>
        <label className={styles.stockField}><span>메모</span><input className={styles.input} value={draft.memo} onChange={event => patch({ memo: event.target.value })} placeholder="메모" /></label>
      </div></details>
      {error ? <p className={styles.stockHint}>{error}</p> : null}
      <div className={styles.stockFormFooter}>
        <button type="submit" className={styles.pdfBtn}>자재 저장</button>
        <button type="button" className={styles.ledgerMonthBtn} onClick={onClose}>닫기</button>
      </div>
    </form>
  )
}
