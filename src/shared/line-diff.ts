export type WorkspaceDiffTone = 'context' | 'add' | 'del'

export interface WorkspaceDiffLine {
  text: string
  tone: WorkspaceDiffTone
}

export interface WorkspaceLineDiff {
  lines: WorkspaceDiffLine[]
  additions: number
  deletions: number
}

const MAX_LCS_CELLS = 400_000
const MAX_PREVIEW_LINES = 600

/** Line-oriented diff tuned for localized file edits. */
export function diffTextLines(before: string, after: string): WorkspaceLineDiff {
  const beforeLines = splitLines(before)
  const afterLines = splitLines(after)
  const prefix = commonPrefixLength(beforeLines, afterLines)
  let suffix = 0
  while (
    suffix < beforeLines.length - prefix
    && suffix < afterLines.length - prefix
    && beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]
  ) {
    suffix += 1
  }

  const beforeMiddle = beforeLines.slice(prefix, beforeLines.length - suffix)
  const afterMiddle = afterLines.slice(prefix, afterLines.length - suffix)
  const lines: WorkspaceDiffLine[] = []
  for (const line of beforeLines.slice(0, prefix)) lines.push({ text: line, tone: 'context' })

  let additions = 0
  let deletions = 0
  const middle = diffMiddle(beforeMiddle, afterMiddle)
  for (const line of middle) {
    if (line.tone === 'add') additions += 1
    else if (line.tone === 'del') deletions += 1
    lines.push(line)
  }

  if (suffix > 0) {
    for (const line of beforeLines.slice(beforeLines.length - suffix)) lines.push({ text: line, tone: 'context' })
  }

  return {
    lines: lines.length > MAX_PREVIEW_LINES
      ? [...lines.slice(0, MAX_PREVIEW_LINES), { text: '…', tone: 'context' }]
      : lines,
    additions,
    deletions,
  }
}

function diffMiddle(before: string[], after: string[]): WorkspaceDiffLine[] {
  if (before.length === 0) return after.map((text) => ({ text, tone: 'add' }))
  if (after.length === 0) return before.map((text) => ({ text, tone: 'del' }))
  if (before.length * after.length > MAX_LCS_CELLS) {
    return [
      ...before.map((text): WorkspaceDiffLine => ({ text, tone: 'del' })),
      ...after.map((text): WorkspaceDiffLine => ({ text, tone: 'add' })),
    ]
  }

  const rows = before.length + 1
  const columns = after.length + 1
  const table: Uint32Array[] = Array.from({ length: rows }, () => new Uint32Array(columns))
  for (let i = before.length - 1; i >= 0; i -= 1) {
    const row = table[i]
    const next = table[i + 1]
    if (row === undefined || next === undefined) continue
    for (let j = after.length - 1; j >= 0; j -= 1) {
      row[j] = before[i] === after[j]
        ? (next[j + 1] ?? 0) + 1
        : Math.max(next[j] ?? 0, row[j + 1] ?? 0)
    }
  }

  const lines: WorkspaceDiffLine[] = []
  let i = 0
  let j = 0
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) {
      lines.push({ text: before[i] ?? '', tone: 'context' })
      i += 1
      j += 1
      continue
    }
    const down = table[i + 1]?.[j] ?? 0
    const right = table[i]?.[j + 1] ?? 0
    if (down >= right) {
      lines.push({ text: before[i] ?? '', tone: 'del' })
      i += 1
    } else {
      lines.push({ text: after[j] ?? '', tone: 'add' })
      j += 1
    }
  }
  while (i < before.length) {
    lines.push({ text: before[i] ?? '', tone: 'del' })
    i += 1
  }
  while (j < after.length) {
    lines.push({ text: after[j] ?? '', tone: 'add' })
    j += 1
  }
  return lines
}

function splitLines(value: string): string[] {
  const normalized = value.replace(/\r\n?/g, '\n').replace(/^\uFEFF/u, '')
  if (normalized.length === 0) return []
  const lines = normalized.split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines
}

function commonPrefixLength(left: string[], right: string[]): number {
  const limit = Math.min(left.length, right.length)
  let index = 0
  while (index < limit && left[index] === right[index]) index += 1
  return index
}
