import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { WorkspaceUndoStore, readUndoSnapshot } from '../../src/main/tools/workspace-undo-store'

describe('workspace undo store', () => {
  it('restores file contents and removes files that did not exist', async () => {
    const root = await mkdtemp(join(tmpdir(), 'barn-undo-'))
    const existing = join(root, 'report.txt')
    const created = join(root, 'new.txt')
    await writeFile(existing, 'before\n')
    const store = new WorkspaceUndoStore()

    const restoreExisting = store.record(await readUndoSnapshot(existing))
    await writeFile(existing, 'after\n')
    store.markApplied(restoreExisting, Buffer.from('after\n'))
    const removeCreated = store.record(await readUndoSnapshot(created))
    await writeFile(created, 'created\n')
    store.markApplied(removeCreated, Buffer.from('created\n'))

    const result = await store.restore([removeCreated, restoreExisting])

    expect(result.failed).toEqual([])
    expect(result.removed).toEqual([created])
    expect(result.restored).toEqual([existing])
    expect(await readFile(existing, 'utf8')).toBe('before\n')
    await expect(readFile(created, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    await rm(root, { recursive: true, force: true })
  })

  it('refuses to overwrite a file that changed after the edit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'barn-undo-changed-'))
    const target = join(root, 'report.txt')
    await writeFile(target, 'before\n')
    const store = new WorkspaceUndoStore()
    const changeId = store.record(await readUndoSnapshot(target))
    await writeFile(target, 'after\n')
    store.markApplied(changeId, Buffer.from('after\n'))
    await writeFile(target, 'newer\n')

    const result = await store.restore([changeId])

    expect(result.failed).toEqual([changeId])
    expect(await readFile(target, 'utf8')).toBe('newer\n')
    await rm(root, { recursive: true, force: true })
  })
})
