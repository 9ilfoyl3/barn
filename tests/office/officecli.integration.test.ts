import { mkdtemp, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createOfficeCliExecutor } from '../../src/main/office/officecli-executor'
import { OfficeFileService } from '../../src/main/office/office-file-service'
import { OfficeCliService } from '../../src/main/office/officecli-service'

const enabled = process.env.BARN_OFFICECLI_INTEGRATION === '1'
const binary = join(process.cwd(), 'resources', 'officecli', `${process.platform}-${process.arch}`, process.platform === 'win32' ? 'officecli.exe' : 'officecli')

describe.skipIf(!enabled)('OfficeCLI real binary integration', () => {
  it('creates, edits, validates, and renders real OOXML files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'barn-office-real-'))
    const temp = join(root, 'temp')
    const executor = createOfficeCliExecutor({ binaryPath: binary, privateTempRoot: temp })
    const service = new OfficeCliService(executor, new OfficeFileService(), temp)

    const pptx = join(root, 'deck.pptx')
    const created = await service.create({ format: 'pptx', targetPath: pptx, overwrite: false })
    expect(created.action).toBe('created')
    await service.apply({
      sourcePath: pptx,
      targetPath: pptx,
      operations: [
        { command: 'add', parent: '/', type: 'slide', props: { title: 'Barn OfficeCLI' } },
        { command: 'add', parent: '/slide[1]', type: 'shape', props: { text: 'Real environment validation', x: '2cm', y: '4cm' } },
      ],
    })
    await expect(service.validate(pptx)).resolves.toMatchObject({ success: true })
    const html = await service.renderHtml({ path: pptx, page: 1 })
    expect(await readFile(html, 'utf8')).toContain('Barn OfficeCLI')

    const docx = join(root, 'report.docx')
    await service.create({ format: 'docx', targetPath: docx, overwrite: false })
    await service.apply({
      sourcePath: docx,
      targetPath: docx,
      operations: [
        { command: 'add', parent: '/body', type: 'paragraph', props: { text: '真实环境验证', style: 'Heading1' } },
      ],
    })
    await expect(service.validate(docx)).resolves.toMatchObject({ success: true })

    const xlsx = join(root, 'data.xlsx')
    await service.create({ format: 'xlsx', targetPath: xlsx, overwrite: false })
    await service.apply({
      sourcePath: xlsx,
      targetPath: xlsx,
      operations: [
        { command: 'set', path: '/Sheet1/A1', props: { value: 10 } },
        { command: 'set', path: '/Sheet1/A2', props: { value: 20 } },
        { command: 'set', path: '/Sheet1/A3', props: { value: '=SUM(A1:A2)' } },
      ],
    })
    const get = await executor.run(['get', xlsx, '/Sheet1/A3', '--json'], {
      cwd: root,
      timeoutMs: 120_000,
    })
    expect(get.exitCode).toBe(0)
    expect(get.stdout).toContain('"computedValue": "30"')
    await expect(service.validate(xlsx)).resolves.toMatchObject({ success: true })
    expect((await stat(pptx)).size).toBeGreaterThan(1_000)
    expect((await stat(docx)).size).toBeGreaterThan(1_000)
    expect((await stat(xlsx)).size).toBeGreaterThan(1_000)
  }, 180_000)
})
