import assert from 'node:assert/strict'
import { kstToday, recurringDue, shouldGenerate } from '../src/lib/recurringDate.ts'

const monday = { active: true, repeatType: 'weekly', repeatDays: [1], lastGeneratedDate: null }
assert.equal(recurringDue(monday, '2026-12-21'), true)
assert.equal(recurringDue(monday, '2026-12-23'), false)
assert.equal(shouldGenerate(monday, '2026-12-21'), true)
assert.equal(shouldGenerate({ ...monday, lastGeneratedDate: '2026-12-21' }, '2026-12-21'), false)
assert.equal(shouldGenerate({ ...monday, lastGeneratedDate: '2026-12-21' }, '2026-12-28'), true)
assert.equal(shouldGenerate({ ...monday, active: false }, '2026-12-21'), false)

const monthEnd = { repeatType: 'monthly', repeatDays: [31] }
assert.equal(recurringDue(monthEnd, '2026-01-31'), true)
assert.equal(recurringDue(monthEnd, '2026-02-28'), true)
assert.equal(recurringDue(monthEnd, '2026-04-30'), true)
assert.equal(recurringDue(monthEnd, '2026-04-29'), false)
assert.equal(recurringDue({ repeatType: 'monthly', repeatDays: [1, 15] }, '2026-12-15'), true)
assert.equal(recurringDue({ repeatType: 'monthly', repeatDays: [1, 15] }, '2026-12-16'), false)

assert.match(kstToday(new Date('2026-12-22T16:30:00Z')), /^2026-12-23$/)
console.log('recurring task date rules ok')
