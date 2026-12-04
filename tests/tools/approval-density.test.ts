import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ShellService } from '../../src/main/sandbox/shell-service'
import { ToolService } from '../../src/main/tools/tool-service'

interface RequestedApproval {
  kind: string
  title: string
}

async function countApprovals(
  operation: (service: ToolService, workspace: string) => Promise<unknown>,
): Promise<RequestedApproval[]> {
  const root = await mkdtemp(join(tmpdir(), 'barn-approval-density-'))
  const workspace = join(root, 'workspace')
  const output = join(root, 'output')
  const temp = join(root, 'temp')
  await Promise.all([mkdir(workspace), mkdir(output), mkdir(temp)])
  const requested: RequestedApproval[] = []
  const service = new ToolService({
    workspaceRoot: workspace,
    outputRoot: output,
    privateTempRoot: temp,
    accessRoots: [root],
    getAccessMode: () => 'recommended',
    getPermissions: () => ({
      request: (input) => {
        requested.push({ kind: input.kind, title: input.title })
        return {
          decision: 'approval_required',
          approval: {
            id: crypto.randomUUID(),
            kind: input.kind,
            title: input.title,
            summary: input.summary,
            status: 'pending',
            createdAt: new Date().toISOString(),
          },
        }
      },
      waitForDecision: async () => 'approved',
    }),
    shell: {
      run: async ({ command }: { command: string }) => ({
        stdout: command,
        stderr: '',
        exitCode: 0,
      }),
    } as unknown as ShellService,
  })
  await operation(service, workspace)
  return requested
}

describe('recommended approval density', () => {
  it('shows which ordinary office operations interrupt with approval cards', async () => {
    const matrix = {
      createFile: await countApprovals((service, workspace) => (
        service.execute('write_file', { path: join(workspace, 'new.txt'), content: 'draft\n' })
      )),
      editExistingFile: await countApprovals(async (service, workspace) => {
        const path = join(workspace, 'edit.txt')
        await writeFile(path, 'draft\n')
        return service.execute('edit_file', {
          path,
          edits: [{ oldText: 'draft', newText: 'revised' }],
        })
      }),
      overwriteFile: await countApprovals(async (service, workspace) => {
        const path = join(workspace, 'overwrite.txt')
        await writeFile(path, 'draft\n')
        return service.execute('write_file', { path, content: 'replacement\n' })
      }),
      shellRead: await countApprovals((service, workspace) => (
        service.execute('shell', { command: 'pwd', cwd: workspace })
      )),
      shellCreateDirectory: await countApprovals((service, workspace) => (
        service.execute('shell', { command: 'mkdir -p reports/2026', cwd: workspace })
      )),
      shellCreateEmptyFile: await countApprovals((service, workspace) => (
        service.execute('shell', { command: 'touch notes.txt', cwd: workspace })
      )),
      shellWriteFile: await countApprovals((service, workspace) => (
        service.execute('shell', { command: 'printf "draft\\n" > reports/notes.txt', cwd: workspace })
      )),
    }

    expect(matrix.createFile).toEqual([])
    expect(matrix.editExistingFile).toEqual([])
    expect(matrix.shellRead).toEqual([])
    expect(matrix.overwriteFile.map((approval) => approval.title)).toEqual(['Approve file overwrite'])
    expect(matrix.shellCreateDirectory).toEqual([])
    expect(matrix.shellCreateEmptyFile).toEqual([])
    expect(matrix.shellWriteFile).toEqual([])
  })

  it('counts approvals for a representative daily office workflow', async () => {
    const approvals = await countApprovals(async (service, workspace) => {
      await service.execute('write_file', { path: join(workspace, 'weekly-report.md'), content: '# Draft\n' })
      await service.execute('edit_file', {
        path: join(workspace, 'weekly-report.md'),
        edits: [{ oldText: '# Draft', newText: '# Weekly report' }],
      })
      await service.execute('shell', { command: 'mkdir -p attachments', cwd: workspace })
      await service.execute('shell', { command: 'touch attachments/checklist.txt', cwd: workspace })
      await service.execute('write_file', { path: join(workspace, 'weekly-report.md'), content: '# Final\n' })
      await service.execute('shell', { command: 'ls weekly-report.md', cwd: workspace })
    })

    expect(approvals).toEqual([
      { kind: 'destructive', title: 'Approve file overwrite' },
    ])
  })

  it('keeps approval for existing targets and compound shell writes', async () => {
    const matrix = {
      existingDirectory: await countApprovals(async (service, workspace) => {
        await mkdir(join(workspace, 'existing'))
        return service.execute('shell', { command: 'mkdir existing', cwd: workspace })
      }),
      existingFile: await countApprovals(async (service, workspace) => {
        await writeFile(join(workspace, 'existing.txt'), 'keep\n')
        return service.execute('shell', { command: 'touch existing.txt', cwd: workspace })
      }),
      redirectExistingFile: await countApprovals(async (service, workspace) => {
        await writeFile(join(workspace, 'existing.txt'), 'keep\n')
        return service.execute('shell', { command: 'printf "replace\\n" > existing.txt', cwd: workspace })
      }),
      compoundNewDirectory: await countApprovals((service, workspace) => (
        service.execute('shell', { command: 'mkdir new && echo done', cwd: workspace })
      )),
      commandSubstitution: await countApprovals((service, workspace) => (
        service.execute('shell', { command: 'touch $(pwd)/new.txt', cwd: workspace })
      )),
    }

    expect(matrix.existingDirectory.map((approval) => approval.title)).toEqual(['Approve file-changing command'])
    expect(matrix.existingFile.map((approval) => approval.title)).toEqual(['Approve file-changing command'])
    expect(matrix.redirectExistingFile.map((approval) => approval.title)).toEqual(['Approve file-changing command'])
    expect(matrix.compoundNewDirectory.map((approval) => approval.title)).toEqual(['Approve file-changing command'])
    expect(matrix.commandSubstitution.map((approval) => approval.title)).toEqual(['Approve file-changing command'])
  })

  it('allows simple redirects to new files', async () => {
    const approvals = await countApprovals((service, workspace) => (
      service.execute('shell', { command: 'printf "draft\\n" > new-notes.txt', cwd: workspace })
    ))
    expect(approvals).toEqual([])

    const nested = await countApprovals(async (service, workspace) => {
      await mkdir(join(workspace, 'reports'))
      return service.execute('shell', { command: 'printf "draft\\n" > reports/new-notes.txt', cwd: workspace })
    })
    expect(nested).toEqual([])
  })

})
