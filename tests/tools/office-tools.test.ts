import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { ToolService } from '../../src/main/tools/tool-service'
import type { ShellService } from '../../src/main/sandbox/shell-service'
import type { OfficeCliService } from '../../src/main/office/officecli-service'
import type { OfficeRenderer } from '../../src/main/office/office-renderer'

async function harness() {
  const root = await mkdtemp(join(tmpdir(), 'barn-office-tools-'))
  const workspace = join(root, 'workspace')
  const output = join(root, 'output')
  const temp = join(root, 'temp')
  await Promise.all([mkdir(workspace), mkdir(output), mkdir(temp)])
  const cli = {
    inspect: vi.fn(async (path: string, mode: string) => ({ success: true, data: { path, mode } })),
    create: vi.fn(async (input: { targetPath: string; format: 'docx' | 'pptx' | 'xlsx' }) => ({
      path: input.targetPath,
      action: 'created' as const,
      format: input.format,
      title: input.targetPath.split('/').at(-1)!,
    })),
    apply: vi.fn(async (input: { targetPath: string }) => ({
      path: input.targetPath,
      action: 'updated' as const,
      format: 'pptx' as const,
      title: input.targetPath.split('/').at(-1)!,
    })),
  }
  const renderer = {
    renderPages: vi.fn(async () => ({
      pages: [{ page: 1, data: Buffer.from('png'), width: 1600, height: 900 }],
      totalPages: 1,
    })),
  }
  const service = new ToolService({
    workspaceRoot: workspace,
    outputRoot: output,
    privateTempRoot: temp,
    shell: { run: vi.fn() } as unknown as ShellService,
    office: {
      cli: cli as unknown as OfficeCliService,
      renderer: renderer as unknown as OfficeRenderer,
    },
  })
  return {
    service,
    workspace: await realpath(workspace),
    output: await realpath(output),
    temp: await realpath(temp),
    cli,
    renderer,
  }
}

describe('Office tools', () => {
  it('inspects a DOCX through the structured Office tool', async () => {
    const h = await harness()
    const path = join(h.workspace, 'brief.docx')
    await writeFile(path, 'placeholder')

    const result = await h.service.execute('office_inspect', { path, mode: 'issues', limit: 10 })

    expect(result.isError).not.toBe(true)
    expect(h.cli.inspect).toHaveBeenCalledWith(path, 'issues', { limit: 10 }, undefined)
    expect(result.content[0]?.type).toBe('text')
  })

  it('edits the attached original in place when targetPath is omitted', async () => {
    const h = await harness()
    const path = join(h.workspace, 'deck.pptx')
    await writeFile(path, 'placeholder')

    const result = await h.service.execute('office_apply', {
      path,
      operations: [{ command: 'set', path: '/slide[1]/shape[1]', props: { text: 'Hello' } }],
    }, { taskId: 'task-1' })

    expect(h.cli.apply).toHaveBeenCalledWith(expect.objectContaining({
      sourcePath: path,
      targetPath: path,
    }))
    expect(result.details).toMatchObject({
      artifact: { type: 'file', path, action: 'updated', format: 'pptx' },
    })
  })

  it('creates an Office file under the task output directory when no path is supplied', async () => {
    const h = await harness()
    const result = await h.service.execute('office_create', {
      format: 'pptx',
      name: 'board-deck',
    }, { taskId: 'task-42' })

    const call = h.cli.create.mock.calls[0]?.[0]
    expect(call?.targetPath).toBe(join(h.output, 'task-42', 'board-deck.pptx'))
    expect(result.details).toMatchObject({ artifact: { action: 'created', format: 'pptx' } })
  })

  it('returns rendered Office pages as image content', async () => {
    const h = await harness()
    const path = join(h.workspace, 'deck.pptx')
    await writeFile(path, 'placeholder')

    const result = await h.service.execute('office_render', { path, pages: [1] })

    expect(result.content.some((part) => part.type === 'image')).toBe(true)
    expect(h.renderer.renderPages).toHaveBeenCalledWith(path, { pages: [1] }, undefined)
  })
})
