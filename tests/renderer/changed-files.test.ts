import { describe, expect, it } from 'vitest'
import { changedFilesFromTools } from '../../src/renderer/changed-files'
import type { ToolCallView } from '../../src/renderer/conversation'

function tool(overrides: Partial<ToolCallView>): ToolCallView {
  return {
    id: 'tool-1',
    name: 'edit_file',
    arguments: '{}',
    status: 'success',
    ...overrides,
  }
}

describe('changed files', () => {
  it('uses structured change details when available', () => {
    const files = changedFilesFromTools([
      tool({
        details: {
          changes: [{
            path: '/workspace/src/app.ts',
            displayPath: 'src/app.ts',
            additions: 3,
            deletions: 1,
            changeId: 'undo-1',
            lines: [
              { text: 'old', tone: 'del' },
              { text: 'new', tone: 'add' },
            ],
          }],
        },
      }),
    ])

    expect(files).toEqual([{
      path: '/workspace/src/app.ts',
      displayPath: 'src/app.ts',
      additions: 3,
      deletions: 1,
      lines: [
        { text: 'old', tone: 'del' },
        { text: 'new', tone: 'add' },
      ],
      changeIds: ['undo-1'],
    }])
  })

  it('falls back to edit arguments and aggregates repeated files', () => {
    const files = changedFilesFromTools([
      tool({
        arguments: JSON.stringify({
          path: 'src/app.ts',
          edits: [{ oldText: 'old', newText: 'new\nline' }],
        }),
      }),
      tool({
        id: 'tool-2',
        arguments: JSON.stringify({
          path: 'src/app.ts',
          edits: [{ oldText: 'keep', newText: 'changed' }],
        }),
      }),
      tool({
        id: 'tool-3',
        name: 'write_file',
        arguments: JSON.stringify({ path: 'docs/readme.md', content: 'hello\nworld\n' }),
      }),
      tool({ id: 'tool-4', status: 'error', arguments: JSON.stringify({ path: 'ignored.ts', content: 'x' }), name: 'write_file' }),
    ])

    expect(files).toHaveLength(2)
    expect(files[0]).toMatchObject({
      displayPath: 'src/app.ts',
      additions: 3,
      deletions: 2,
      changeIds: [],
    })
    expect(files[1]).toMatchObject({
      displayPath: 'docs/readme.md',
      additions: 2,
      deletions: 0,
    })
  })
})
