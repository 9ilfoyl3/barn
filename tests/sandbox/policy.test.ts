import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scrubbedShellEnvironment } from '../../src/main/sandbox/environment'
import { seatbeltProfile } from '../../src/main/sandbox/macos-seatbelt'
import { resolveSandboxPolicy } from '../../src/main/sandbox/policy'

describe('sandbox policy', () => {
  it('allows output writes without granting the workspace', () => {
    const workspaceRoot = resolve('work', 'workspace')
    const outputRoot = resolve('work', 'output')
    const policy = resolveSandboxPolicy({
      mode: 'output-write',
      workspaceRoot,
      outputRoot,
      privateTempRoot: resolve('tmp', 'barn-private'),
    })
    expect(policy.writeRoots).toContain(outputRoot)
    expect(policy.writeRoots).not.toContain(workspaceRoot)
    expect(policy.denyPaths).toContain(join(homedir(), '.ssh'))
  })

  it('adds authorized user-file roots to reads and writes', () => {
    const workspaceRoot = resolve('work', 'workspace')
    const outputRoot = resolve('work', 'output')
    const userRoot = resolve('Users', 'example', 'Desktop')
    const policy = resolveSandboxPolicy({
      mode: 'workspace-write',
      workspaceRoot,
      outputRoot,
      privateTempRoot: resolve('tmp', 'barn-private'),
      additionalReadRoots: [userRoot],
      additionalWriteRoots: [userRoot],
    })
    expect(policy.readRoots).toContain(userRoot)
    expect(policy.writeRoots).toContain(userRoot)
  })

  it('scrubs ambient credentials and redirects temp', () => {
    const environment = scrubbedShellEnvironment({
      PATH: '/usr/bin:/bin',
      OPENAI_API_KEY: 'secret',
      AWS_SESSION_TOKEN: 'secret',
      HOME: '/Users/example',
    }, '/tmp/barn-private')
    expect(environment.PATH).toBe('/usr/bin:/bin')
    expect(environment.OPENAI_API_KEY).toBeUndefined()
    expect(environment.AWS_SESSION_TOKEN).toBeUndefined()
    expect(environment.HOME).toBeUndefined()
    expect(environment.TMPDIR).toBe('/tmp/barn-private')
  })

  it.skipIf(process.platform !== 'darwin')('generates a network-denying Seatbelt profile', () => {
    const workspaceRoot = resolve('work', 'workspace')
    const outputRoot = resolve('work', 'output')
    const policy = resolveSandboxPolicy({
      mode: 'workspace-write',
      workspaceRoot,
      outputRoot,
      privateTempRoot: resolve('tmp', 'barn-private'),
    })
    const profile = seatbeltProfile({
      command: 'true',
      cwd: workspaceRoot,
      policy,
    })
    expect(profile).toContain('(deny network*)')
    expect(profile).toContain(`(subpath ${JSON.stringify(workspaceRoot)})`)
    expect(profile).toContain(`(subpath ${JSON.stringify(outputRoot)})`)
  })

  it.skipIf(process.platform !== 'darwin')('allows metadata traversal to authorized roots', () => {
    const workspaceRoot = resolve('/Users/example/project')
    const outputRoot = resolve('/Users/example/output')
    const policy = resolveSandboxPolicy({
      mode: 'workspace-write',
      workspaceRoot,
      outputRoot,
      privateTempRoot: resolve('/Users/example/tmp'),
    })
    const profile = seatbeltProfile({
      command: 'true',
      cwd: workspaceRoot,
      policy,
    })
    expect(profile).toContain('(allow file-read-metadata')
    expect(profile).toContain('(literal "/Users")')
    expect(profile).toContain('(literal "/Users/example")')
    expect(profile).toContain('(deny file-read* (subpath "/Users"))')
    expect(profile).not.toContain('(allow file-read*\n  (subpath "/Users")')
  })
})
