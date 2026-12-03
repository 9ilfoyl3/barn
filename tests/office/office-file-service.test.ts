import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { OfficeFileService } from '../../src/main/office/office-file-service'

describe('OfficeFileService', () => {
  it('edits the source path in place when targetPath is the source', async () => {
    const root = await mkdtemp(join(tmpdir(), 'barn-office-file-'))
    const source = join(root, 'deck.pptx')
    await writeFile(source, 'original')
    const service = new OfficeFileService()

    const result = await service.mutateAtomic({
      sourcePath: source,
      targetPath: source,
      apply: async (workingPath) => writeFile(workingPath, 'updated'),
      validate: async () => undefined,
    })

    expect(result).toEqual({ path: source, action: 'updated' })
    expect(await readFile(source, 'utf8')).toBe('updated')
  })

  it('leaves the original unchanged when validation fails', async () => {
    const root = await mkdtemp(join(tmpdir(), 'barn-office-file-'))
    const source = join(root, 'report.docx')
    await writeFile(source, 'original')
    const service = new OfficeFileService()

    await expect(service.mutateAtomic({
      sourcePath: source,
      targetPath: source,
      apply: async (workingPath) => writeFile(workingPath, 'broken'),
      validate: async () => { throw new Error('invalid ooxml') },
    })).rejects.toThrow('invalid ooxml')

    expect(await readFile(source, 'utf8')).toBe('original')
  })

  it('rejects an overwrite while the source changes externally', async () => {
    const root = await mkdtemp(join(tmpdir(), 'barn-office-file-'))
    const source = join(root, 'report.docx')
    await writeFile(source, 'original')
    const service = new OfficeFileService()

    await expect(service.mutateAtomic({
      sourcePath: source,
      targetPath: source,
      apply: async (workingPath) => {
        await new Promise((resolve) => setTimeout(resolve, 10))
        await writeFile(source, 'external change')
        await writeFile(workingPath, 'barn change')
      },
      validate: async () => undefined,
    })).rejects.toThrow('File changed while Barn was editing it')

    expect(await readFile(source, 'utf8')).toBe('external change')
  })

  it('creates a new file atomically and refuses overwrite unless allowed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'barn-office-file-'))
    const target = join(root, 'new.xlsx')
    const service = new OfficeFileService()

    await expect(service.createAtomic({
      targetPath: target,
      overwrite: false,
      create: async (workingPath) => writeFile(workingPath, 'created'),
      validate: async () => undefined,
    })).resolves.toEqual({ path: target, action: 'created' })

    await expect(service.createAtomic({
      targetPath: target,
      overwrite: false,
      create: async (workingPath) => writeFile(workingPath, 'replaced'),
      validate: async () => undefined,
    })).rejects.toThrow('File already exists')
  })
})
