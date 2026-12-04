import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { WorkspaceUndoResult } from '../../shared/models'

export interface WorkspaceUndoSnapshot {
  path: string
  before?: Buffer
  mode: number
}

interface UndoRecord extends WorkspaceUndoSnapshot {
  bytes: number
  afterDigest?: string
}

const MAX_RECORDS = 80
const MAX_TOTAL_BYTES = 48 * 1024 * 1024

/** Keeps recent pre-edit file snapshots so the UI can undo a completed run. */
export class WorkspaceUndoStore {
  private readonly records = new Map<string, UndoRecord>()
  private totalBytes = 0

  record(snapshot: WorkspaceUndoSnapshot): string {
    const id = `workspace-undo:${randomUUID()}`
    const record: UndoRecord = {
      ...snapshot,
      bytes: snapshot.before?.byteLength ?? 0,
    }
    this.records.set(id, record)
    this.totalBytes += record.bytes
    this.evict()
    return id
  }

  markApplied(changeId: string, after: Buffer): void {
    const record = this.records.get(changeId)
    if (record === undefined) return
    record.afterDigest = digest(after)
  }

  async restore(changeIds: string[]): Promise<WorkspaceUndoResult> {
    const result: WorkspaceUndoResult = { restored: [], removed: [], failed: [] }
    for (const changeId of changeIds) {
      const record = this.records.get(changeId)
      if (record === undefined) {
        result.failed.push(changeId)
        continue
      }
      try {
        const current = await readFile(record.path).catch((error: unknown) => {
          if (isMissingPath(error)) return undefined
          throw error
        })
        if (current === undefined && record.before !== undefined) {
          result.failed.push(changeId)
          continue
        }
        if (current !== undefined && record.afterDigest !== undefined && digest(current) !== record.afterDigest) {
          result.failed.push(changeId)
          continue
        }
        if (record.before === undefined) {
          await rm(record.path, { force: true })
          result.removed.push(record.path)
        } else {
          await writeBytesAtomically(record.path, record.before, record.mode)
          result.restored.push(record.path)
        }
        this.records.delete(changeId)
        this.totalBytes -= record.bytes
      } catch {
        result.failed.push(changeId)
      }
    }
    return result
  }

  private evict(): void {
    while (this.records.size > MAX_RECORDS || this.totalBytes > MAX_TOTAL_BYTES) {
      const oldest = this.records.entries().next().value as [string, UndoRecord] | undefined
      if (oldest === undefined) return
      this.records.delete(oldest[0])
      this.totalBytes -= oldest[1].bytes
    }
  }
}

export async function readUndoSnapshot(path: string): Promise<WorkspaceUndoSnapshot> {
  try {
    const info = await stat(path)
    if (!info.isFile()) throw new Error(`Not a file: ${path}`)
    const before = await readFile(path)
    return { path, before, mode: info.mode & 0o777 }
  } catch (error) {
    if (!isMissingPath(error)) throw error
    return { path, mode: 0o600 }
  }
}

async function writeBytesAtomically(path: string, content: Buffer, mode: number): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = join(dirname(path), `.${basename(path)}.barn-undo-${randomUUID()}.tmp`)
  const handle = await open(temporary, 'wx', mode)
  try {
    await handle.writeFile(content)
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

function digest(value: Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

function isMissingPath(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && (error as { code?: unknown }).code === 'ENOENT'
}
