import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { scrubbedShellEnvironment } from '../sandbox/environment'
import { OfficeError } from './office-errors'

const OUTPUT_DRAIN_GRACE_MS = 150
const KILL_SETTLE_GRACE_MS = 250

export interface OfficeCliRunOptions {
  cwd: string
  timeoutMs?: number
  maxOutputBytes?: number
  signal?: AbortSignal
}

export interface OfficeCliRunResult {
  exitCode: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  aborted: boolean
}

export interface OfficeCliExecutor {
  run(args: string[], options: OfficeCliRunOptions): Promise<OfficeCliRunResult>
}

export interface OfficeCliExecutorOptions {
  binaryPath: string
  privateTempRoot: string
  environment?: NodeJS.ProcessEnv
  spawnImpl?: typeof spawn
}

export function createOfficeCliExecutor(options: OfficeCliExecutorOptions): OfficeCliExecutor {
  const spawnImpl = options.spawnImpl ?? spawn
  return {
    async run(args, runOptions) {
      try {
        const info = await stat(options.binaryPath)
        if (!info.isFile()) throw new Error(`Not a file: ${options.binaryPath}`)
      } catch (error) {
        throw new OfficeError('binary_missing', 'Office editing is unavailable in this build.', error)
      }

      runOptions.signal?.throwIfAborted()
      return new Promise((resolve, reject) => {
        let child: ReturnType<typeof spawn>
        try {
          child = spawnImpl(options.binaryPath, args, {
            cwd: runOptions.cwd,
            env: {
              ...scrubbedShellEnvironment(options.environment ?? process.env, options.privateTempRoot),
              OFFICECLI_SKIP_UPDATE: '1',
              OFFICECLI_NO_AUTO_RESIDENT: '1',
            },
            // Own the whole OfficeCLI process tree. LibreOffice can leave soffice
            // children behind when only the direct OfficeCLI process is killed.
            detached: process.platform !== 'win32',
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
          })
        } catch (error) {
          reject(error)
          return
        }

        let stdout = ''
        let stderr = ''
        let timedOut = false
        let aborted = false
        let settled = false
        let exitCode: number | null | undefined
        let exitTimer: NodeJS.Timeout | undefined
        let killTimer: NodeJS.Timeout | undefined
        const maxOutputBytes = runOptions.maxOutputBytes ?? 10_000_000
        const append = (current: string, chunk: Buffer): string => {
          if (Buffer.byteLength(current) >= maxOutputBytes) return current
          return (current + chunk.toString('utf8')).slice(0, maxOutputBytes)
        }
        const closeStreams = (): void => {
          child.stdout?.destroy()
          child.stderr?.destroy()
        }
        const killGroup = (): void => {
          if (child.pid === undefined) return
          try {
            if (process.platform !== 'win32') {
              process.kill(-child.pid, 'SIGKILL')
            } else {
              child.kill('SIGKILL')
            }
          } catch {
            try {
              child.kill('SIGKILL')
            } catch {
              // The process may already have exited.
            }
          }
        }
        const finish = (): void => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          if (exitTimer !== undefined) clearTimeout(exitTimer)
          if (killTimer !== undefined) clearTimeout(killTimer)
          runOptions.signal?.removeEventListener('abort', abort)
          closeStreams()
          resolve({ exitCode: exitCode ?? null, stdout, stderr, timedOut, aborted })
        }
        const stop = (): void => {
          killGroup()
          if (killTimer === undefined) {
            killTimer = setTimeout(finish, KILL_SETTLE_GRACE_MS)
          }
        }
        const timer = setTimeout(() => {
          timedOut = true
          stop()
        }, runOptions.timeoutMs ?? 120_000)
        const abort = (): void => {
          aborted = true
          stop()
        }
        runOptions.signal?.addEventListener('abort', abort, { once: true })

        child.stdout?.on('data', (chunk: Buffer) => {
          stdout = append(stdout, chunk)
        })
        child.stderr?.on('data', (chunk: Buffer) => {
          stderr = append(stderr, chunk)
        })
        child.once('error', (error) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          if (exitTimer !== undefined) clearTimeout(exitTimer)
          if (killTimer !== undefined) clearTimeout(killTimer)
          runOptions.signal?.removeEventListener('abort', abort)
          reject(error)
        })
        child.once('close', () => {
          if (settled) return
          finish()
        })
        child.once('exit', (code) => {
          // A grandchild that inherited stdout/stderr can delay close forever.
          // Exit is authoritative for the OfficeCLI command. Once the direct
          // child is gone, the process group may still contain LibreOffice
          // descendants; terminate them after a bounded output drain.
          exitCode = code
          exitTimer = setTimeout(() => {
            killGroup()
            finish()
          }, OUTPUT_DRAIN_GRACE_MS)
        })
      })
    },
  }
}
