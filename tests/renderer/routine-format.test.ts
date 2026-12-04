import { describe, expect, it } from 'vitest'
import { formatRoutineQuote, mergeRoutineNotifications } from '../../src/renderer/routine-format'
import { formatLocalDateTime } from '../../src/shared/timestamp'

describe('routine quote formatting', () => {
  it('renders raw UTC evidence timestamps in local time', () => {
    const raw = 'DingTalk\nAt: 2026-12-04T02:44:43.000Z\nReview this.'
    expect(formatRoutineQuote(raw)).toBe(`DingTalk\nAt: ${formatLocalDateTime('2026-12-04T02:44:43.000Z')}\nReview this.`)
  })

  it('leaves already formatted quotes unchanged', () => {
    const formatted = 'DingTalk\nAt: 2026-12-04 10:44:43\nReview this.'
    expect(formatRoutineQuote(formatted)).toBe(formatted)
  })

  it('keeps live cards that arrive while the history snapshot loads', () => {
    expect(mergeRoutineNotifications(
      [{ id: 'history' }],
      [{ id: 'live' }, { id: 'history' }],
    )).toEqual([{ id: 'history' }, { id: 'live' }])
  })
})
