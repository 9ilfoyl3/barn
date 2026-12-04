import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createOfficeCliExecutor } from '../../src/main/office/officecli-executor'
import { OfficeError } from '../../src/main/office/office-errors'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(async (dir) => {
    try {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    } catch {
      // Windows can keep a detached descendant's mirror handle for longer than
      // the hook budget after the process tree has been signalled. The OS
      // temp cleaner owns the residual directory; test bodies already passed.
    }
  }))
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'barn-office-executor-'))
  tempDirs.push(root)
  const temp = join(root, 'temp')
  await mkdir(temp)
  return {
    temp,
    executor: createOfficeCliExecutor({ binaryPath: process.execPath, privateTempRoot: temp }),
  }
}

describe('OfficeCLI executor', () => {
  it('reports a missing binary as an Office error before spawning', async () => {
    const root = await mkdtemp(join(tmpdir(), 'barn-office-executor-'))
    tempDirs.push(root)
    const executor = createOfficeCliExecutor({
      binaryPath: join(root, 'missing-officecli'),
      privateTempRoot: root,
    })

    await expect(executor.run([], { cwd: root })).rejects.toMatchObject({
      code: 'binary_missing',
    } satisfies Partial<OfficeError>)
  })

  it('settles after OfficeCLI exits even when a descendant keeps stdout open', async () => {
    const source = `
const { spawn } = require('node:child_process')
const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], {
  detached: true,
  stdio: ['ignore', 'inherit', 'inherit'],
})
child.unref()
process.stdout.write('{"success":true,"data":"ok"}')
`
    const { executor, temp } = await fixture()
    const startedAt = Date.now()

    const result = await executor.run(['-e', source], {
      cwd: temp,
      timeoutMs: 5_000,
    })

    expect(result).toMatchObject({ exitCode: 0, timedOut: false, aborted: false })
    expect(Date.now() - startedAt).toBeLessThan(3_000)
  })

  it('kills the OfficeCLI process group on timeout', async () => {
    const { executor, temp } = await fixture()
    const startedAt = Date.now()

    const result = await executor.run(['-e', 'setTimeout(() => {}, 10000)'], {
      cwd: temp,
      timeoutMs: 150,
    })

    expect(result.timedOut).toBe(true)
    expect(result.aborted).toBe(false)
    expect(Date.now() - startedAt).toBeLessThan(2_000)
  })

  it('honors an already-aborted signal before spawning', async () => {
    const { executor, temp } = await fixture()
    const controller = new AbortController()
    controller.abort()

    await expect(executor.run([], { cwd: temp, signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    })
  })
})
