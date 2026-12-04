import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { OfficeCliService } from '../../src/main/office/officecli-service'
import { OfficeError } from '../../src/main/office/office-errors'
import { OfficeFileService } from '../../src/main/office/office-file-service'
import type { OfficeCliExecutor, OfficeCliRunResult } from '../../src/main/office/officecli-executor'

function ok(data: unknown = 'ok'): OfficeCliRunResult {
  return {
    exitCode: 0,
    stdout: JSON.stringify({ success: true, data }),
    stderr: '',
    timedOut: false,
    aborted: false,
  }
}

function fakeExecutor(handler: (args: string[]) => OfficeCliRunResult = () => ok()) {
  const calls: string[][] = []
  const executor: OfficeCliExecutor = {
    async run(args) {
      calls.push(args)
      return handler(args)
    },
  }
  return { executor, calls }
}

describe('OfficeCliService', () => {
  it('runs inspect and validate through structured JSON commands', async () => {
    const { executor, calls } = fakeExecutor((args) => ok(args[0] === 'view' ? { slides: [] } : 'valid'))
    const root = await mkdtemp(join(tmpdir(), 'barn-office-cli-'))
    const path = join(root, 'deck.pptx')
    await writeFile(path, 'placeholder')
    const service = new OfficeCliService(executor, new OfficeFileService(), root)

    await service.inspect(path, 'outline', { limit: 5 })
    await service.validate(path)

    expect(calls[0]).toEqual(['view', path, 'outline', '--json', '--limit', '5'])
    expect(calls[1]).toEqual(['validate', path, '--json'])
  })

  it('runs batch edits in place and validates the staged file', async () => {
    const { executor, calls } = fakeExecutor()
    const root = await mkdtemp(join(tmpdir(), 'barn-office-cli-'))
    const path = join(root, 'deck.pptx')
    await writeFile(path, 'placeholder')
    const service = new OfficeCliService(executor, new OfficeFileService(), root)

    const result = await service.apply({
      sourcePath: path,
      targetPath: path,
      operations: [{ command: 'set', path: '/slide[1]/shape[1]', props: { text: 'Hello' } }],
    })

    expect(result.action).toBe('updated')
    expect(calls[0]?.[0]).toBe('batch')
    expect(calls[0]).toEqual(expect.arrayContaining(['--input', '--stop-on-error', '--json']))
    expect(calls[1]?.[0]).toBe('validate')
    expect(await readFile(path, 'utf8')).toBe('placeholder')
  })

  it('rejects unsupported file formats before spawning', async () => {
    const { executor, calls } = fakeExecutor()
    const root = await mkdtemp(join(tmpdir(), 'barn-office-cli-'))
    const service = new OfficeCliService(executor, new OfficeFileService(), root)

    await expect(service.validate(join(root, 'legacy.doc'))).rejects.toBeInstanceOf(OfficeError)
    expect(calls).toHaveLength(0)
  })

  it('surfaces locked-file errors with an actionable message', async () => {
    const { executor } = fakeExecutor(() => ({
      exitCode: 1,
      stdout: JSON.stringify({ success: false, data: null, message: 'file_locked: held by resident process' }),
      stderr: '',
      timedOut: false,
      aborted: false,
    }))
    const root = await mkdtemp(join(tmpdir(), 'barn-office-cli-'))
    const path = join(root, 'deck.pptx')
    await writeFile(path, 'placeholder')
    const service = new OfficeCliService(executor, new OfficeFileService(), root)

    await expect(service.validate(path)).rejects.toMatchObject({
      code: 'file_locked',
      message: expect.stringContaining('Close the file'),
    })
  })

  it('maps a LibreOffice crash to a retryable render failure', async () => {
    const { executor } = fakeExecutor(() => ({
      exitCode: 134,
      stdout: '',
      stderr: 'soffice[123]: SIGABRT while rendering /tmp/report.docx',
      timedOut: false,
      aborted: false,
    }))
    const root = await mkdtemp(join(tmpdir(), 'barn-office-cli-'))
    const path = join(root, 'report.docx')
    await writeFile(path, 'placeholder')
    const service = new OfficeCliService(executor, new OfficeFileService(), root)

    await expect(service.renderHtml({ path })).rejects.toMatchObject({
      code: 'render_unavailable',
      message: expect.stringContaining('retry'),
      cause: expect.stringContaining('SIGABRT'),
    })
  })
})
