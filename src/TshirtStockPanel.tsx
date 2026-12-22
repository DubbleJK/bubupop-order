import { useEffect, useState } from 'react'
import {
  KIDS_SIZES,
  STOCK_FILTERS,
  orderedSizes,
  adjustTshirtStock,
  cancelTshirtOrder,
  defaultTarget,
  loadTshirtStock,
  markTshirtOrdered,
  receiveTshirtOrder,
  setTshirtStock,
  setTshirtTarget,
  stockTone,
  type TshirtColor,
  type TshirtKind,
  type TshirtStockRow,
} from './lib/tshirtStock'
import './tshirtStockPanel.css'

export function TshirtStockPanel() {
  const [rows, setRows] = useState<TshirtStockRow[]>([])
  const [note, setNote] = useState('')
  const [filter, setFilter] = useState<{ kind: TshirtKind; color: TshirtColor }>(STOCK_FILTERS[0])
  const [busy, setBusy] = useState('')
  const [qtyDraft, setQtyDraft] = useState<Record<string, string>>({})
  const [orderQty, setOrderQty] = useState<Record<string, string>>({})
  const [receiveQty, setReceiveQty] = useState<Record<string, string>>({})
  const [targetOpen, setTargetOpen] = useState(false)
  const [panelOpen, setPanelOpen] = useState(false)
  const [adultTarget, setAdultTarget] = useState('10')
  const [kidsTarget, setKidsTarget] = useState('5')
  const [targetDraft, setTargetDraft] = useState<Record<string, string>>({})
  const [targetFilter, setTargetFilter] = useState<{ kind: TshirtKind; color: TshirtColor }>(STOCK_FILTERS[0])

  const reload = async () => {
    const loaded = await loadTshirtStock()
    setRows(loaded.rows)
    setNote(loaded.missing ? '티셔츠 재고 표를 아직 만들지 않았습니다.' : loaded.error ? '티셔츠 재고를 불러오지 못했습니다.' : '')
  }

  useEffect(() => {
    void reload()
  }, [])

  const shown = rows.filter(row => row.kind === filter.kind && row.color === filter.color)

  const run = async (id: string, work: () => Promise<{ error: string }>) => {
    if (busy) return
    setBusy(id)
    const result = await work()
    setBusy('')
    if (result.error) {
      setNote(result.error)
      return
    }
    setNote('')
    await reload()
  }

  const saveTargets = async (updates: { row: TshirtStockRow; target: number }[]) => {
    if (busy) return
    setBusy('target')
    for (const item of updates) {
      const result = await setTshirtTarget(item.row.kind, item.row.color, item.row.size, item.target)
      if (result.error || result.target == null) {
        setBusy('')
        setNote(result.error || '기준 수량을 저장하지 못했습니다.')
        await reload()
        return
      }
    }
    setBusy('')
    setNote('')
    await reload()
    setTargetOpen(false)
  }

  return (
    <section className="shirtStock" aria-label="티셔츠 재고" data-open={panelOpen ? 'true' : undefined}>
      <div className="shirtStockHead">
        <h2>티셔츠 재고</h2>
        <div className="shirtStockHeadActions">
          {panelOpen ? (
            <button type="button" className="shirtStockGear" aria-label="기준 설정" onClick={() => {
              setAdultTarget('10')
              setKidsTarget('5')
              setTargetFilter(filter)
              setTargetDraft(Object.fromEntries(rows.map(row => [row.id, String(row.targetQty)])))
              setTargetOpen(true)
            }}>⚙</button>
          ) : null}
          <button
            type="button"
            className="shirtStockArrow"
            aria-expanded={panelOpen}
            aria-label={panelOpen ? '티셔츠 재고 접기' : '티셔츠 재고 열기'}
            onClick={() => setPanelOpen(open => !open)}
          >
            <span aria-hidden="true">{panelOpen ? '▾' : '▸'}</span>
          </button>
        </div>
      </div>
      {panelOpen ? (
        <>
          {note ? <p className="shirtStockNote">{note}</p> : null}
          <div className="shirtStockFilters">
            {STOCK_FILTERS.map(item => (
              <button key={item.label} type="button" className={filter.kind === item.kind && filter.color === item.color ? 'shirtStockFilterOn' : 'shirtStockFilter'} onClick={() => setFilter(item)}>
                {item.short}
              </button>
            ))}
          </div>
          <div className="shirtStockList">
            {orderedSizes(filter.kind).map(size => {
              const row = shown.find(item => item.size === size)
              const tone = row ? stockTone(row.qty, row.minQty) : ''
              return (
                <div key={size} className="shirtStockRow" data-low={tone || undefined}>
                  <b>{size}{row && row.orderedQty > 0 ? <small>발주중 {row.orderedQty}</small> : null}</b>
                  <button type="button" className="shirtQtyBtn" disabled={!row || !!busy} onClick={() => row && void run(row.id, () => adjustTshirtStock(row.kind, row.color, row.size, -1))}>-1</button>
                  <input
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={row ? qtyDraft[row.id] ?? String(row.qty) : ''}
                    disabled={!row || !!busy}
                    aria-label={`${size} 수량`}
                    onFocus={event => event.target.select()}
                    onChange={event => row && setQtyDraft(prev => ({ ...prev, [row.id]: event.target.value.replace(/[^\d]/g, '') }))}
                    onBlur={() => {
                      if (!row) return
                      const qty = Math.max(0, Number(qtyDraft[row.id] ?? row.qty) || 0)
                      setQtyDraft(prev => {
                        const next = { ...prev }
                        delete next[row.id]
                        return next
                      })
                      if (qty === row.qty) return
                      void run(row.id, () => setTshirtStock(row.kind, row.color, row.size, qty))
                    }}
                  />
                  <button type="button" className="shirtQtyBtn" disabled={!row || !!busy} onClick={() => row && void run(row.id, () => adjustTshirtStock(row.kind, row.color, row.size, 1))}>+1</button>
                  <input
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={orderQty[size] ?? '1'}
                    aria-label={`${size} 발주 추가 수량`}
                    onFocus={event => event.target.select()}
                    onChange={event => setOrderQty(prev => ({ ...prev, [size]: event.target.value.replace(/[^\d]/g, '') }))}
                  />
                  <button type="button" className="shirtOrderBtn" disabled={!row || !!busy} onClick={() => row && void run(row.id, () => markTshirtOrdered(row.kind, row.color, row.size, Math.max(0, Number(orderQty[size] ?? '1') || 0)))}>발주 추가</button>
                  {row && row.orderedQty > 0 ? (
                    <>
                      <input
                        inputMode="numeric"
                        pattern="[0-9]*"
                        value={receiveQty[row.id] ?? String(row.orderedQty)}
                        aria-label={`${size} 수령 수량`}
                        onFocus={event => event.target.select()}
                        onChange={event => setReceiveQty(prev => ({ ...prev, [row.id]: event.target.value.replace(/[^\d]/g, '') }))}
                      />
                      <button type="button" className="shirtReceiveBtn" disabled={!!busy} onClick={() => void run(row.id, () => receiveTshirtOrder(row.kind, row.color, row.size, Math.max(0, Number(receiveQty[row.id] ?? row.orderedQty) || 0)))}>수령 완료</button>
                      <button type="button" className="shirtCancelBtn" disabled={!!busy} onClick={() => { if (window.confirm(`${size} 발주를 취소할까요?`)) void run(row.id, () => cancelTshirtOrder(row.kind, row.color, row.size)) }}>취소</button>
                    </>
                  ) : null}
                </div>
              )
            })}
          </div>
        </>
      ) : null}
      {targetOpen ? (
        <div className="shirtStockBack">
          <div className="shirtStockDialog" role="dialog" aria-label="기준 설정">
            <h3>기준 설정</h3>
            <p>0이면 발주 필요에서 빠집니다. 성인 기본 {defaultTarget('M')}, 아동 기본 {defaultTarget('110')}. 공통 기준 저장은 면·기능, 화이트·블랙 전체에 적용됩니다.</p>
            {note ? <p className="shirtStockNote">{note}</p> : null}
            <div className="shirtTargetCommon">
              <div className="shirtTargetCommonFields">
                <label>성인 공통<input inputMode="numeric" value={adultTarget} onChange={event => setAdultTarget(event.target.value.replace(/[^\d]/g, ''))} /></label>
                <label>아동 공통<input inputMode="numeric" value={kidsTarget} onChange={event => setKidsTarget(event.target.value.replace(/[^\d]/g, ''))} /></label>
              </div>
              <button type="button" className="shirtCommonSave" disabled={!!busy} onClick={() => {
                const adult = Math.max(0, Number(adultTarget) || 0)
                const kids = Math.max(0, Number(kidsTarget) || 0)
                void saveTargets(rows.map(row => ({ row, target: (KIDS_SIZES as readonly string[]).includes(row.size) ? kids : adult })))
              }}>공통 기준 저장</button>
            </div>
            <div className="shirtStockFilters">
              {STOCK_FILTERS.map(item => (
                <button key={item.label} type="button" className={targetFilter.kind === item.kind && targetFilter.color === item.color ? 'shirtStockFilterOn' : 'shirtStockFilter'} onClick={() => setTargetFilter(item)}>
                  {item.short}
                </button>
              ))}
            </div>
            {orderedSizes(targetFilter.kind).map(size => {
              const row = rows.find(item => item.kind === targetFilter.kind && item.color === targetFilter.color && item.size === size)
              return (
                <label key={`${targetFilter.kind}-${targetFilter.color}-${size}`}>{size}
                  <input
                    inputMode="numeric"
                    disabled={!row}
                    value={row ? targetDraft[row.id] ?? String(row.targetQty) : ''}
                    onChange={event => row && setTargetDraft(prev => ({ ...prev, [row.id]: event.target.value.replace(/[^\d]/g, '') }))}
                  />
                </label>
              )
            })}
            <div className="shirtStockDialogActions">
              <button type="button" onClick={() => setTargetOpen(false)}>닫기</button>
              <button type="button" disabled={!!busy} onClick={() => {
                const picked = rows.filter(row => row.kind === targetFilter.kind && row.color === targetFilter.color)
                void saveTargets(picked.map(row => ({ row, target: Math.max(0, Number(targetDraft[row.id]) || 0) })))
              }}>이 종류 저장</button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  )
}
