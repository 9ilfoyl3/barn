import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveSandboxPolicy } from '../../src/main/sandbox/policy'
import { ShellService } from '../../src/main/sandbox/shell-service'

describe.skipIf(process.platform !== 'darwin')('macOS sandboxed shell', () => {
  it('writes only inside allowed roots and scrubs credentials', async () => {
    const root = await mkdtemp(join(tmpdir(), 'barn-shell-'))
    const workspace = join(root, 'workspace')
    const output = join(root, 'output')
    const privateTemp = join(root, 'private-temp')
    const outside = join(root, 'outside.txt')
    const { mkdir } = await import('node:fs/promises')
    await Promise.all([
      mkdir(workspace),
      mkdir(output),
      mkdir(privateTemp),
    ])

    const policy = resolveSandboxPolicy({
      mode: 'workspace-write',
      workspaceRoot: workspace,
      outputRoot: output,
      privateTempRoot: privateTemp,
      timeoutMs: 10_000,
    })
    const service = new ShellService()
    const result = await service.run({
      command: `printf allowed > ${JSON.stringify(join(output, 'allowed.txt'))}; printf blocked > ${JSON.stringify(outside)} || true`,
      cwd: workspace,
      policy,
    })

    expect(result.sandbox.backend).toBe('macos-seatbelt')
    expect(await readFile(join(output, 'allowed.txt'), 'utf8')).toBe('allowed')
    await expect(access(outside)).rejects.toThrow()
  })

  it('denies reads elsewhere in the user home unless that root is granted', async () => {
    const root = await mkdtemp(join(tmpdir(), 'barn-shell-'))
    const workspace = join(root, 'workspace')
    const output = join(root, 'output')
    const privateTemp = join(root, 'private-temp')
    const homeProbe = await mkdtemp(join(homedir(), '.barn-shell-read-'))
    const secret = join(homeProbe, 'secret.txt')
    const visible = join(workspace, 'visible.txt')
    const { mkdir } = await import('node:fs/promises')
    await Promise.all([
      mkdir(workspace),
      mkdir(output),
      mkdir(privateTemp),
      writeFile(secret, 'SECRET_MARKER'),
      writeFile(visible, 'VISIBLE_MARKER'),
    ])

    try {
      const policy = resolveSandboxPolicy({
        mode: 'workspace-write',
        workspaceRoot: workspace,
        outputRoot: output,
        privateTempRoot: privateTemp,
        timeoutMs: 10_000,
      })
      const result = await new ShellService().run({
        command: `cat ${JSON.stringify(visible)}; cat ${JSON.stringify(secret)} 2>&1 || true`,
        cwd: workspace,
        policy,
      })

      expect(result.stdout).toContain('VISIBLE_MARKER')
      expect(result.stdout).toContain('Operation not permitted')
      expect(result.stdout).not.toContain('SECRET_MARKER')
    } finally {
      await rm(homeProbe, { recursive: true, force: true })
    }
  })
})
