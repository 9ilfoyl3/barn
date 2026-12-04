import { diffTextLines, type WorkspaceDiffLine, type WorkspaceDiffTone } from '../shared/line-diff'
import type { VisibleFileChange } from '../shared/models'
import type { ToolCallView } from './conversation'

export type ChangedFile = VisibleFileChange

interface ChangeDetail {
  path: string
  displayPath: string
  additions: number
  deletions: number
  lines: WorkspaceDiffLine[]
  changeId?: string
}

export function changedFilesFromTools(tools: ToolCallView[]): ChangedFile[] {
  const files = new Map<string, ChangedFile>()
  for (const tool of tools) {
    if (tool.status !== 'success') continue
    const details = changesFromDetails(tool.details)
    const changes = details ?? changesFromArguments(tool)
    for (const change of changes) {
      const key = change.path
      const current = files.get(key)
      if (current === undefined) {
        files.set(key, {
          path: change.path,
          displayPath: change.displayPath,
          additions: change.additions,
          deletions: change.deletions,
          lines: [...change.lines],
          changeIds: change.changeId === undefined ? [] : [change.changeId],
        })
        continue
      }
      current.additions += change.additions
      current.deletions += change.deletions
      if (current.lines.length > 0 && change.lines.length > 0) current.lines.push({ text: '⋯', tone: 'context' })
      current.lines.push(...change.lines)
      if (change.changeId !== undefined) current.changeIds.push(change.changeId)
    }
  }
  return [...files.values()]
}

function changesFromDetails(value: unknown): ChangeDetail[] | undefined {
  if (!isRecord(value) || !Array.isArray(value.changes)) return undefined
  const changes = value.changes.flatMap((entry): ChangeDetail[] => {
    if (!isRecord(entry)) return []
    const path = typeof entry.path === 'string' ? entry.path : undefined
    const displayPath = typeof entry.displayPath === 'string' ? entry.displayPath : path
    if (path === undefined || displayPath === undefined) return []
    return [{
      path,
      displayPath,
      additions: nonNegativeNumber(entry.additions),
      deletions: nonNegativeNumber(entry.deletions),
      lines: diffLines(entry.lines),
      ...(typeof entry.changeId === 'string' ? { changeId: entry.changeId } : {}),
    }]
  })
  return changes.length === 0 ? undefined : changes
}

function changesFromArguments(tool: ToolCallView): ChangeDetail[] {
  if (tool.name !== 'edit_file' && tool.name !== 'write_file') return []
  const args = argumentsRecord(tool.arguments)
  if (args === undefined) return []
  const path = typeof args.path === 'string' ? args.path : undefined
  if (path === undefined || path.length === 0) return []

  if (tool.name === 'write_file') {
    const content = typeof args.content === 'string' ? args.content : ''
    const diff = diffTextLines('', content)
    return [{
      path,
      displayPath: path,
      additions: diff.additions,
      deletions: diff.deletions,
      lines: diff.lines,
    }]
  }

  if (!Array.isArray(args.edits)) return []
  const lines: WorkspaceDiffLine[] = []
  let additions = 0
  let deletions = 0
  for (const [index, edit] of args.edits.entries()) {
    if (!isRecord(edit) || typeof edit.oldText !== 'string' || typeof edit.newText !== 'string') continue
    if (index > 0) lines.push({ text: '⋯', tone: 'context' })
    const diff = diffTextLines(edit.oldText, edit.newText)
    additions += diff.additions
    deletions += diff.deletions
    lines.push(...diff.lines)
  }
  return [{
    path,
    displayPath: path,
    additions,
    deletions,
    lines,
  }]
}

function diffLines(value: unknown): WorkspaceDiffLine[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((line): WorkspaceDiffLine[] => {
    if (!isRecord(line) || typeof line.text !== 'string') return []
    const tone: WorkspaceDiffTone = line.tone === 'add' || line.tone === 'del' ? line.tone : 'context'
    return [{ text: line.text, tone }]
  })
}

function argumentsRecord(value: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(value)
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function nonNegativeNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
