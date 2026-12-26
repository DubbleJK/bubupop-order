import { useEffect, useState } from 'react'
import styles from './App.module.css'
import {
  KIDS_SIZES,
  adultSizes,
  loadTshirtStock,
  shouldDeductStock,
  stockId,
  stockPair,
  type TshirtStockRow,
} from './lib/tshirtStock'
import type { TshirtItem } from './types'

export function TshirtSizeFields({
  item,
  editing = false,
  onChange,
}: {
  item: TshirtItem
  editing?: boolean
  onChange: (next: TshirtItem) => void
}) {
  const [rows, setRows] = useState<TshirtStockRow[]>([])
  const [note, setNote] = useState('')
  const [kidsOpen, setKidsOpen] = useState((item.kidsSizes ?? []).some(entry => entry.quantity > 0))
  const pair = stockPair(item)

  useEffect(() => {
    if (!pair) return
    let cancel = false
    void loadTshirtStock().then(result => {
      if (cancel) return
      setRows(result.rows)
      setNote(result.missing ? '매장 재고 표가 아직 없습니다. 수량은 보여 주지 않습니다.' : result.error ? '매장 재고를 불러오지 못했습니다.' : '')
    })
    return () => {
      cancel = true
    }
  }, [pair?.kind, pair?.color])

  const setSize = (size: string, raw: string) => {
    const qty = Math.max(0, Number(raw) || 0)
    onChange({ ...item, sizes: { ...item.sizes, [size]: qty } })
  }
  const setKid = (size: string, raw: string) => {
    const qty = Math.max(0, Number(raw) || 0)
    const rest = (item.kidsSizes ?? []).filter(entry => entry.size !== size)
    onChange({ ...item, kidsSizes: qty > 0 ? [...rest, { size, quantity: qty }] : rest })
  }

  if (!item.shirtType || !item.color) {
    return <p className={styles.hint}>종류와 색상을 고르면 사이즈별 수량을 입력할 수 있습니다.</p>
  }

  return (
    <div className={styles.tshirtSizes}>
      <span className={styles.sizeLabel}>사이즈별 수량</span>
      <div className={styles.tshirtSizeGrid}>
        {adultSizes(pair?.kind || 'cotton').map(size => {
          const qty = item.sizes?.[size] ?? 0
          const held = pair ? rows.find(row => row.id === stockId(pair.kind, pair.color, size))?.qty : undefined
          const short = held != null && qty > held ? qty - held : 0
          return (
            <label key={size} className={short > 0 ? styles.tshirtSizeCellWarn : styles.tshirtSizeCell}>
              <span>{size}</span>
              <input inputMode="numeric" value={qty || ''} onChange={event => setSize(size, event.target.value)} aria-label={`${size} 수량`} />
              {held != null ? <small>보유 {held}장</small> : null}
              {short > 0 ? <em>부족 {short}장 · 무지 발주 필요</em> : null}
            </label>
          )
        })}
      </div>
      {note ? <p className={styles.hint}>{note}</p> : null}
      <button type="button" className={styles.ledgerMonthBtn} onClick={() => setKidsOpen(open => !open)}>
        {kidsOpen ? '아동 사이즈 접기' : '아동 사이즈 110~160'}
      </button>
      {kidsOpen ? (
        <div className={styles.tshirtSizeGrid}>
          {KIDS_SIZES.map(size => {
            const qty = item.kidsSizes?.find(entry => entry.size === size)?.quantity ?? 0
            const held = pair ? rows.find(row => row.id === stockId(pair.kind, pair.color, size))?.qty : undefined
            const short = held != null && qty > held ? qty - held : 0
            return (
              <label key={size} className={short > 0 ? styles.tshirtSizeCellWarn : styles.tshirtSizeCell}>
                <span>{size}</span>
                <input inputMode="numeric" value={qty || ''} onChange={event => setKid(size, event.target.value)} aria-label={`아동 ${size} 수량`} />
                {held != null ? <small>보유 {held}장</small> : null}
                {short > 0 ? <em>부족 {short}장 · 무지 발주 필요</em> : null}
              </label>
            )
          })}
        </div>
      ) : null}
      {pair ? (
        <label className={styles.radioLabel}>
          <input
            type="checkbox"
            checked={shouldDeductStock(item)}
            onChange={event => onChange({ ...item, deductStock: event.target.checked })}
          />
          <span>{editing ? '저장 시 이전 수량과의 차액만 매장 재고에 반영 (늘면 차감, 줄면 복구)' : '저장 시 매장 재고에서 빼기 (면 XS~4XL, 기능성 SS~5L, 아동 110~160)'}</span>
        </label>
      ) : null}
      <label className={styles.tshirtSizeMemo}>
        <span>사이즈 메모</span>
        <textarea
          rows={2}
          placeholder="칸에 없는 사이즈나 상담 메모"
          value={item.sizeMemo ?? ''}
          onChange={event => onChange({ ...item, sizeMemo: event.target.value })}
        />
      </label>
    </div>
  )
}
