import { describe, expect, it } from 'vitest'
import {
  dingtalkCursorText,
  dingtalkTimeText,
  displayTime,
} from '../../src/main/connectors/event-source-utils'

describe('connector time helpers', () => {
  it('parses DingTalk wall-clock timestamps as Asia/Shanghai', () => {
    expect(dingtalkTimeText('2026-12-04 14:33:41')).toBe('2026-12-04T06:33:41.000Z')
    expect(dingtalkTimeText('2026-12-04T14:33:41+08:00')).toBe('2026-12-04T06:33:41.000Z')
    expect(dingtalkTimeText(1_765_000_000_000)).toBe(new Date(1_765_000_000_000).toISOString())
  })

  it('renders the cursor in the documented DingTalk CLI format', () => {
    expect(dingtalkCursorText('2026-12-04T06:33:41.000Z')).toBe('2026-12-04 14:33:41')
  })

  it('renders readable local evidence instead of raw ISO timestamps', () => {
    const value = '2026-12-04T02:44:43.000Z'
    const expected = new Intl.DateTimeFormat('sv-SE', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(value))
    expect(displayTime(value)).toBe(expected)
    expect(displayTime(value)).not.toContain('T')
  })
})
