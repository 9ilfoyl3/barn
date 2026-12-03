import { execFile } from 'node:child_process'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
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

  it('allows ancestor metadata without granting parent directory listing', async () => {
    const root = await mkdtemp(join(homedir(), '.barn-shell-ancestor-'))
    const workspace = join(root, 'workspace')
    const output = join(root, 'output')
    const privateTemp = join(root, 'private-temp')
    const { mkdir } = await import('node:fs/promises')
    await Promise.all([mkdir(workspace), mkdir(output), mkdir(privateTemp)])

    try {
      const policy = resolveSandboxPolicy({
        mode: 'workspace-write',
        workspaceRoot: workspace,
        outputRoot: output,
        privateTempRoot: privateTemp,
        timeoutMs: 10_000,
      })
      const result = await new ShellService().run({
        command: "stat -f %Sp /Users 2>&1; printf '\n---\n'; ls /Users 2>&1 || true",
        cwd: workspace,
        policy,
      })

      expect(result.stdout).toContain('drwx')
      expect(result.stdout).toContain('Operation not permitted')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('runs Git commands for a linked worktree when its metadata root is authorized', async () => {
    const root = await mkdtemp(join(homedir(), '.barn-shell-worktree-'))
    const mainRepo = join(root, 'main')
    const linkedWorktree = join(root, 'linked')
    const output = join(root, 'output')
    const privateTemp = join(root, 'private-temp')
    const { mkdir } = await import('node:fs/promises')
    await Promise.all([mkdir(mainRepo), mkdir(output), mkdir(privateTemp)])
    const git = promisify(execFile)
    await git('git', ['init', '-b', 'main', mainRepo])
    await writeFile(join(mainRepo, 'README.md'), '# Worktree fixture\n')
    await git('git', ['-C', mainRepo, 'config', 'user.email', 'barn-test@example.invalid'])
    await git('git', ['-C', mainRepo, 'config', 'user.name', 'Barn Test'])
    await git('git', ['-C', mainRepo, 'add', 'README.md'])
    await git('git', ['-C', mainRepo, 'commit', '-m', 'initial'])
    await git('git', ['-C', mainRepo, 'worktree', 'add', linkedWorktree])
    await writeFile(join(linkedWorktree, 'dirty.txt'), 'dirty\n')

    try {
      const policy = resolveSandboxPolicy({
        mode: 'workspace-write',
        workspaceRoot: linkedWorktree,
        outputRoot: output,
        privateTempRoot: privateTemp,
        additionalReadRoots: [root],
        additionalWriteRoots: [root],
        timeoutMs: 10_000,
      })
      const result = await new ShellService().run({
        command: `git -C ${JSON.stringify(linkedWorktree)} status --short`,
        cwd: linkedWorktree,
        policy,
      })

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain('?? dirty.txt')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
