import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { scrubbedShellEnvironment } from '../sandbox/environment'
import { OfficeError } from './office-errors'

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
        const maxOutputBytes = runOptions.maxOutputBytes ?? 10_000_000
        const append = (current: string, chunk: Buffer): string => {
          if (Buffer.byteLength(current) >= maxOutputBytes) return current
          return (current + chunk.toString('utf8')).slice(0, maxOutputBytes)
        }
        const kill = (): void => {
          try {
            child.kill('SIGKILL')
          } catch {
            // The process may already have exited.
          }
        }
        const timer = setTimeout(() => {
          timedOut = true
          kill()
        }, runOptions.timeoutMs ?? 120_000)
        const abort = (): void => {
          aborted = true
          kill()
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
          runOptions.signal?.removeEventListener('abort', abort)
          reject(error)
        })
        child.once('close', (exitCode) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          runOptions.signal?.removeEventListener('abort', abort)
          resolve({ exitCode, stdout, stderr, timedOut, aborted })
        })
      })
    },
  }
}
