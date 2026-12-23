import { useEffect, useState } from 'react'
import { listChoices, loadRecurringTasks, saveRecurringTask, deleteRecurringTask, generateRecurringTasks, WEEKDAY_CHOICES, type RecurringTask, type RepeatType } from './lib/recurringTasks'
import type { OrderListDef } from './lib/orderLanes'
import './recurringTasks.css'

const MONTH_DAYS = Array.from({ length: 31 }, (_, index) => index + 1)

function repeatLabel(task: RecurringTask): string {
  if (task.repeatType === 'weekly') {
    const names = task.repeatDays.map(day => WEEKDAY_CHOICES.find(item => item.day === day)?.label ?? String(day))
    return `매주 ${names.join(', ')}`
  }
  return `매달 ${task.repeatDays.join(', ')}일`
}

function blankTask(lists: OrderListDef[]): RecurringTask {
  return {
    id: `recur-${Date.now()}`,
    title: '',
    targetList: lists.find(list => list.name.includes('은진') && list.name.includes('할일'))?.name || lists.find(list => list.name.includes('은진'))?.name || lists[0]?.name || '할일 목록',
    repeatType: 'weekly',
    repeatDays: [1],
    active: true,
    lastGeneratedDate: null,
    updatedAt: '',
  }
}

export function RecurringTasksModal({
  lists,
  onClose,
  onGenerated,
}: {
  lists: OrderListDef[]
  onClose: () => void
  onGenerated: () => void
}) {
  const choices = listChoices(lists)
  const [tasks, setTasks] = useState<RecurringTask[]>([])
  const [draft, setDraft] = useState<RecurringTask>(() => blankTask(choices))
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  const reload = async () => {
    const loaded = await loadRecurringTasks()
    setTasks(loaded.tasks)
    setNote(loaded.error)
  }

  useEffect(() => {
    void reload()
  }, [])

  const toggleDay = (day: number) => {
    setDraft(prev => ({
      ...prev,
      repeatDays: prev.repeatDays.includes(day) ? prev.repeatDays.filter(item => item !== day) : [...prev.repeatDays, day].sort((a, b) => a - b),
    }))
  }

  const save = async () => {
    if (busy) return
    if (!draft.title.trim()) {
      setNote('내용을 입력해 주세요.')
      return
    }
    if (draft.repeatDays.length === 0) {
      setNote('반복할 요일이나 날짜를 골라 주세요.')
      return
    }
    setBusy(true)
    const saved = await saveRecurringTask(draft)
    if (saved.error) {
      setBusy(false)
      setNote(saved.error)
      return
    }
    await generateRecurringTasks()
    setBusy(false)
    setNote('')
    setDraft(blankTask(choices))
    await reload()
    onGenerated()
  }

  return (
    <div className="recurBack">
      <div className="recurPanel" role="dialog" aria-label="반복 일정 관리">
        <h2>반복 일정 관리</h2>
        <p>지정한 요일이나 날짜가 되면 고른 목록에 일반 항목처럼 들어갑니다.</p>
        {note ? <p className="recurNote">{note}</p> : null}
        <label>내용<input value={draft.title} onChange={event => setDraft(prev => ({ ...prev, title: event.target.value }))} /></label>
        <label>들어갈 목록
          <select value={draft.targetList} onChange={event => setDraft(prev => ({ ...prev, targetList: event.target.value }))}>
            {choices.map(list => <option key={list.id} value={list.name}>{list.name}</option>)}
          </select>
        </label>
        <div className="recurTypes">
          <button type="button" className={draft.repeatType === 'weekly' ? 'recurOn' : ''} onClick={() => setDraft(prev => ({ ...prev, repeatType: 'weekly' as RepeatType, repeatDays: [1] }))}>매주</button>
          <button type="button" className={draft.repeatType === 'monthly' ? 'recurOn' : ''} onClick={() => setDraft(prev => ({ ...prev, repeatType: 'monthly' as RepeatType, repeatDays: [1] }))}>매달</button>
        </div>
        <div className="recurDays">
          {(draft.repeatType === 'weekly' ? WEEKDAY_CHOICES.map(item => ({ day: item.day, label: item.label })) : MONTH_DAYS.map(day => ({ day, label: String(day) }))).map(item => (
            <button key={item.day} type="button" className={draft.repeatDays.includes(item.day) ? 'recurOn' : ''} onClick={() => toggleDay(item.day)}>{item.label}</button>
          ))}
        </div>
        <label className="recurActive"><input type="checkbox" checked={draft.active} onChange={event => setDraft(prev => ({ ...prev, active: event.target.checked }))} /> 사용</label>
        <div className="recurActions">
          <button type="button" onClick={() => setDraft(blankTask(choices))}>새로 입력</button>
          <button type="button" disabled={busy} onClick={() => void save()}>저장</button>
        </div>
        <ul className="recurList">
          {tasks.map(task => (
            <li key={task.id}>
              <div>
                <strong>{task.title}</strong>
                <span>{task.targetList} · {repeatLabel(task)} · {task.active ? '사용' : '중지'}</span>
              </div>
              <button type="button" disabled={busy} onClick={() => {
                void saveRecurringTask({ ...task, active: !task.active }).then(async result => {
                  if (result.error) setNote(result.error)
                  else {
                    if (!task.active) {
                      await generateRecurringTasks()
                      onGenerated()
                    }
                    await reload()
                  }
                })
              }}>{task.active ? '중지' : '사용'}</button>
              <button type="button" onClick={() => setDraft(task)}>수정</button>
              <button type="button" disabled={busy} onClick={() => {
                if (!window.confirm(`${task.title} 반복 일정을 지울까요? 이미 목록에 있는 항목은 그대로입니다.`)) return
                void deleteRecurringTask(task.id).then(async result => {
                  if (result.error) setNote(result.error)
                  else await reload()
                })
              }}>삭제</button>
            </li>
          ))}
        </ul>
        <button type="button" className="recurClose" onClick={onClose}>닫기</button>
      </div>
    </div>
  )
}
