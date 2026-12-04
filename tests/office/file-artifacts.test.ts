import { describe, expect, it } from 'vitest'
import { fileArtifactFromToolResult, parseFileArtifact } from '../../src/main/artifacts/file-artifacts'
import { fileArtifactsForSession, fileChangesForSession } from '../../src/main/tasks/task-keeper'

const artifact = {
  type: 'file' as const,
  path: '/Users/bobby/Documents/deck.pptx',
  action: 'updated' as const,
  format: 'pptx',
  title: 'deck.pptx',
}

describe('File artifact projection', () => {
  it('extracts a successful file artifact from any file-mutating tool', () => {
    expect(fileArtifactFromToolResult({ details: { artifact } })).toEqual(artifact)
    expect(fileArtifactFromToolResult({ details: { artifact }, isError: true })).toBeUndefined()
    expect(fileArtifactFromToolResult({ details: {} })).toBeUndefined()
  })

  it('rejects relative artifact paths', () => {
    expect(parseFileArtifact({ ...artifact, path: 'relative/deck.pptx' })).toBeUndefined()
  })

  it('deduplicates artifacts by path and keeps the latest action', () => {
    const sessions = {
      read: () => [
        { type: 'tool.artifact', data: { artifact } },
        { type: 'tool.artifact', data: { artifact: { ...artifact, action: 'created' as const } } },
        { type: 'tool.artifact', data: { artifact: { ...artifact, path: '/Users/bobby/Documents/report.docx', format: 'docx', title: 'report.docx' } } },
      ],
    }
    expect(fileArtifactsForSession(sessions as never, 'session-1')).toEqual([
      { ...artifact, action: 'created' },
      { ...artifact, path: '/Users/bobby/Documents/report.docx', format: 'docx', title: 'report.docx' },
    ])
  })

  it('aggregates line-level changes from worker tool results', () => {
    const sessions = {
      read: () => [
        {
          type: 'agent.message',
          data: {
            message: {
              role: 'toolResult',
              details: {
                changes: [{
                  path: '/workspace/notes.txt',
                  displayPath: 'notes.txt',
                  additions: 2,
                  deletions: 1,
                  changeId: 'undo-1',
                  lines: [
                    { text: 'old', tone: 'del' },
                    { text: 'new', tone: 'add' },
                  ],
                }],
              },
            },
          },
        },
        {
          type: 'agent.message',
          data: {
            message: {
              role: 'toolResult',
              details: {
                changes: [{
                  path: '/workspace/notes.txt',
                  displayPath: 'notes.txt',
                  additions: 1,
                  deletions: 0,
                  changeId: 'undo-2',
                  lines: [{ text: 'extra', tone: 'add' }],
                }],
              },
            },
          },
        },
      ],
    }

    expect(fileChangesForSession(sessions as never, 'session-1')).toEqual([{
      path: '/workspace/notes.txt',
      displayPath: 'notes.txt',
      additions: 3,
      deletions: 1,
      changeIds: ['undo-1', 'undo-2'],
      lines: [
        { text: 'old', tone: 'del' },
        { text: 'new', tone: 'add' },
        { text: '⋯', tone: 'context' },
        { text: 'extra', tone: 'add' },
      ],
    }])
  })
})
