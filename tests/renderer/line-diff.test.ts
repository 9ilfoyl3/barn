import { describe, expect, it } from 'vitest'
import { diffTextLines } from '../../src/shared/line-diff'

describe('line diff', () => {
  it('reports additions and deletions for localized edits', () => {
    const diff = diffTextLines(
      'title\nold one\nmiddle\nold two\n',
      'title\nnew one\ncontinued\nmiddle\nnew two\n',
    )

    expect(diff.additions).toBe(3)
    expect(diff.deletions).toBe(2)
    expect(diff.lines).toContainEqual({ text: 'new one', tone: 'add' })
    expect(diff.lines).toContainEqual({ text: 'old two', tone: 'del' })
    expect(diff.lines).toContainEqual({ text: 'middle', tone: 'context' })
  })

  it('treats a new file as all additions', () => {
    const diff = diffTextLines('', 'first\nsecond\n')
    expect(diff.additions).toBe(2)
    expect(diff.deletions).toBe(0)
  })

  it('normalizes CRLF without adding spurious changes', () => {
    const diff = diffTextLines('alpha\r\nbeta\r\n', 'alpha\nbeta\n')
    expect(diff.additions).toBe(0)
    expect(diff.deletions).toBe(0)
  })
})
