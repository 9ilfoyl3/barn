import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join, relative, sep } from 'node:path'
import { createInterface } from 'node:readline'
import type { z } from 'zod'
import type { ToolExecutionResult } from '../../shared/agent-protocol'
import { credentialDenyPaths } from '../access/denied-paths'
import { scrubbedShellEnvironment } from '../sandbox/environment'
import { isDeniedPath } from '../tools/workspace-path-policy'
import type { findFilesInput, searchFilesInput } from '../tools/workspace-search'

const MAX_SEARCH_FILE_BYTES = 2 * 1024 * 1024
const MAX_OUTPUT_BYTES = 50 * 1024
const MAX_RG_STDERR_BYTES = 64 * 1024
const MAX_LINE_CHARS = 500
const DEFAULT_TIMEOUT_MS = 30_000

export interface SearchBackendDescription {
  provider: 'bundled-rg' | 'path-rg' | 'unavailable'
  executable?: string
}

export interface SearchBackend {
  describe(): SearchBackendDescription
  isAvailable(): boolean
  findFiles(
    root: string,
    input: z.infer<typeof findFilesInput>,
    signal?: AbortSignal,
  ): Promise<ToolExecutionResult | undefined>
  searchFiles(
    root: string,
    input: z.infer<typeof searchFilesInput>,
    signal?: AbortSignal,
  ): Promise<ToolExecutionResult | undefined>
}

export interface RipgrepSearchOptions {
  privateTempRoot: string
  workspaceRoot?: string
  bundledRoot?: string
  allowPathFallback?: boolean
  executablePath?: string
  timeoutMs?: number
}

class RipgrepUnavailable extends Error {}

export class RipgrepSearch implements SearchBackend {
  private readonly timeoutMs: number
  private resolved: { executable: string; provider: 'bundled-rg' | 'path-rg' } | undefined
  private resolutionAttempted = false

  constructor(private readonly options: RipgrepSearchOptions) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  describe(): SearchBackendDescription {
    const resolved = this.resolve()
    return resolved === undefined
      ? { provider: 'unavailable' }
      : { provider: resolved.provider, executable: resolved.executable }
  }

  isAvailable(): boolean {
    return this.resolve() !== undefined
  }

  async findFiles(
    root: string,
    input: z.infer<typeof findFilesInput>,
    signal?: AbortSignal,
  ): Promise<ToolExecutionResult | undefined> {
    if (input.includeDirectories) return undefined
    const rootInfo = await stat(root)
    if (!rootInfo.isDirectory()) return undefined

    const executable = this.resolve()
    if (executable === undefined) return undefined
    const matches: string[] = []
    let limitReached = false
    const run = await runRipgrepLines(
      executable.executable,
      [
        '--files',
        '--no-config',
        '--color=never',
        '--path-separator=/',
        ...ignoreArgs(root, this.isUserFiles(root)),
        ...(input.pattern === '*' ? [] : ['--glob', input.pattern]),
        '.',
      ],
      root,
      this.options.privateTempRoot,
      this.timeoutMs,
      signal,
      (line) => {
        const path = normalizePath(line.trim())
        if (path === '' || isDeniedPath(join(root, path))) return
        if (matches.length >= input.maxResults) {
          limitReached = true
          return 'stop'
        }
        matches.push(path)
        if (matches.length >= input.maxResults) {
          limitReached = true
          return 'stop'
        }
      },
    )

    if (!run.stopped && run.exitCode === 1 && matches.length === 0) {
      return result(root, [], 0, false, `No files found matching ${JSON.stringify(input.pattern)}`)
    }
    if (!run.stopped && run.exitCode === 2 && matches.length === 0) {
      return errorResult(run.stderr || 'ripgrep failed while listing files')
    }

    const text = matches.join('\n') || `No files found matching ${JSON.stringify(input.pattern)}`
    return result(
      root,
      matches,
      0,
      limitReached,
      limitReached ? `${text}\n\n[${input.maxResults} results limit reached; refine the pattern]` : text,
      run.exitCode === 2 ? run.stderr : undefined,
    )
  }

  async searchFiles(
    root: string,
    input: z.infer<typeof searchFilesInput>,
    signal?: AbortSignal,
  ): Promise<ToolExecutionResult | undefined> {
    const rootInfo = await stat(root)
    if (!rootInfo.isDirectory()) return undefined

    const executable = this.resolve()
    if (executable === undefined) return undefined
    const outputLines: string[] = []
    const matchingFiles = new Set<string>()
    let matches = 0
    let scanned = 0
    let outputBytes = 0
    let limitReached = false
    let outputTruncated = false

    const run = await runRipgrepLines(
      executable.executable,
      [
        '--json',
        '--no-config',
        '--color=never',
        '--path-separator=/',
        ...ignoreArgs(root, this.isUserFiles(root)),
        '--max-filesize', `${MAX_SEARCH_FILE_BYTES}`,
        '--max-count', `${Math.max(1, input.maxResults)}`,
        ...(input.literal ? ['--fixed-strings'] : []),
        ...(input.ignoreCase ? ['--ignore-case'] : []),
        ...(input.context > 0 ? ['--context', `${input.context}`] : []),
        ...(input.glob === undefined ? [] : ['--glob', input.glob]),
        '--',
        input.query,
        '.',
      ],
      root,
      this.options.privateTempRoot,
      this.timeoutMs,
      signal,
      (line) => {
        if (line.trim() === '') return
        let event: Record<string, unknown>
        try {
          event = JSON.parse(line) as Record<string, unknown>
        } catch {
          return
        }
        if (event.type === 'summary') {
          const stats = asRecord(asRecord(event.data)?.stats)
          if (typeof stats?.searches === 'number') scanned = stats.searches
          return
        }
        if (event.type !== 'match' && event.type !== 'context') return

        const data = asRecord(event.data)
        const path = normalizePath(stringValue(asRecord(data?.path)?.text))
        const lineNumber = typeof data?.line_number === 'number' ? data.line_number : undefined
        const lineText = stringValue(asRecord(data?.lines)?.text).replace(/\r?\n$/, '')
        if (path === '' || lineNumber === undefined || isDeniedPath(join(root, path))) return

        if (event.type === 'match') {
          matches++
          matchingFiles.add(path)
          if (matches > input.maxResults) {
            limitReached = true
            return 'stop'
          }
        }

        const formatted = `${path}:${lineNumber}:${lineText.slice(0, MAX_LINE_CHARS)}`
        const lineBytes = Buffer.byteLength(`${formatted}\n`)
        if (outputBytes + lineBytes > MAX_OUTPUT_BYTES) {
          outputTruncated = true
          return 'stop'
        }
        outputLines.push(formatted)
        outputBytes += lineBytes
      },
    )

    if (!run.stopped && run.exitCode === 1 && outputLines.length === 0) {
      return {
        content: [{ type: 'text', text: `No matches for ${JSON.stringify(input.query)}` }],
        details: { path: root, matches: 0, matchingFiles: 0, scanned: 0, skipped: 0, limitReached: false, outputTruncated: false },
      }
    }
    if (!run.stopped && run.exitCode === 2 && outputLines.length === 0) {
      return errorResult(run.stderr || 'ripgrep failed while searching files')
    }

    const text = outputLines.join('\n') || `No matches for ${JSON.stringify(input.query)}`
    const notices: string[] = []
    if (limitReached) notices.push(`${input.maxResults} matches limit reached; use a narrower glob or query`)
    if (outputTruncated) notices.push('50KB output limit reached')
    return {
      content: [{ type: 'text', text: notices.length === 0 ? text : `${text}\n\n[${notices.join('. ')}]` }],
      details: {
        path: root,
        matches,
        matchingFiles: matchingFiles.size,
        scanned,
        skipped: 0,
        limitReached,
        outputTruncated,
        ...(run.exitCode === 2 ? { warning: truncate(run.stderr, 2_000) } : {}),
      },
    }
  }

  private isUserFiles(root: string): boolean {
    if (this.options.workspaceRoot === undefined) return true
    return !pathInside(this.options.workspaceRoot, root)
  }

  private resolve(): { executable: string; provider: 'bundled-rg' | 'path-rg' } | undefined {
    if (this.resolutionAttempted) return this.resolved
    this.resolutionAttempted = true
    const explicit = this.options.executablePath ?? process.env.BARN_RG_PATH
    if (explicit !== undefined && isExecutableFile(explicit)) {
      this.resolved = { executable: explicit, provider: 'path-rg' }
      return this.resolved
    }
    const binary = process.platform === 'win32' ? 'rg.exe' : 'rg'
    if (this.options.bundledRoot !== undefined) {
      const bundled = join(this.options.bundledRoot, `${process.platform}-${process.arch}`, binary)
      if (isExecutableFile(bundled)) {
        this.resolved = { executable: bundled, provider: 'bundled-rg' }
        return this.resolved
      }
    }
    if (this.options.allowPathFallback === true) {
      const onPath = findOnPath(binary)
      if (onPath !== undefined) {
        this.resolved = { executable: onPath, provider: 'path-rg' }
        return this.resolved
      }
    }
    return undefined
  }
}

interface LineRunResult {
  exitCode: number | null
  stderr: string
  stopped: boolean
}

type LineHandler = (line: string) => 'stop' | void

async function runRipgrepLines(
  executable: string,
  args: string[],
  cwd: string,
  privateTempRoot: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  onLine: LineHandler,
): Promise<LineRunResult> {
  signal?.throwIfAborted()
  const env = scrubbedShellEnvironment(process.env, privateTempRoot)
  env.RIPGREP_CONFIG_PATH = ''
  env.NO_COLOR = '1'
  for (const key of ['SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT'] as const) {
    const value = process.env[key]
    if (value !== undefined) env[key] = value
  }

  return new Promise<LineRunResult>((resolvePromise, reject) => {
    const child = spawn(executable, args, {
      cwd,
      env,
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    let settled = false
    let stopped = false
    let timedOut = false
    let aborted = false

    const cleanup = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
    const finish = (lineResult: LineRunResult): void => {
      if (settled) return
      settled = true
      cleanup()
      resolvePromise(lineResult)
    }
    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const kill = (): void => {
      try {
        child.kill('SIGKILL')
      } catch {
        // The process may already have exited.
      }
    }
    const stop = (): void => {
      stopped = true
      kill()
      finish({ exitCode: null, stderr, stopped: true })
    }
    const abort = (): void => {
      aborted = true
      kill()
      fail(new Error('Search was aborted'))
    }
    const timer = setTimeout(() => {
      timedOut = true
      kill()
      fail(new Error('Search timed out'))
    }, timeoutMs)
    timer.unref?.()
    signal?.addEventListener('abort', abort, { once: true })

    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      if (Buffer.byteLength(stderr) >= MAX_RG_STDERR_BYTES) return
      stderr += chunk
      if (Buffer.byteLength(stderr) > MAX_RG_STDERR_BYTES) stderr = truncate(stderr, MAX_RG_STDERR_BYTES)
    })

    const lines = createInterface({ input: child.stdout!, crlfDelay: Infinity })
    lines.on('line', (line) => {
      if (settled) return
      try {
        if (onLine(line) === 'stop') stop()
      } catch (error) {
        kill()
        fail(error instanceof Error ? error : new Error(String(error)))
      }
    })

    child.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') fail(new RipgrepUnavailable('ripgrep is unavailable'))
      else fail(error)
    })
    child.once('close', (exitCode) => {
      lines.close()
      if (settled) return
      if (aborted || timedOut) return
      finish({ exitCode, stderr, stopped })
    })
  })
}

function ignoreArgs(root: string, userFiles: boolean): string[] {
  const args = [
    '--hidden',
    ...(userFiles ? ['--no-ignore'] : []),
    '--iglob', '!**/.git/**',
    '--iglob', '!**/node_modules/**',
    '--iglob', '!**/$RECYCLE.BIN/**',
    '--iglob', '!**/System Volume Information/**',
    '--iglob', '!**/.DS_Store',
    '--iglob', '!**/.env',
    '--iglob', '!**/.env.*',
    '--iglob', '!**/credentials',
    '--iglob', '!**/credentials.json',
    '--iglob', '!**/.netrc',
    '--iglob', '!**/.git-credentials',
    '--iglob', '!**/.npmrc',
    '--iglob', '!**/.pypirc',
  ]
  for (const denied of credentialDenyPaths(homedir())) {
    if (!pathInside(root, denied)) continue
    const rel = normalizePath(relative(root, denied))
    if (rel === '' || rel.startsWith('..')) continue
    args.push('--iglob', `!${rel}/**`, '--iglob', `!${rel}`)
  }
  return args
}

function pathInside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

function result(
  root: string,
  matches: string[],
  skipped: number,
  limitReached: boolean,
  text: string,
  warning?: string,
): ToolExecutionResult {
  return {
    content: [{ type: 'text', text }],
    details: {
      path: root,
      matches: matches.length,
      skipped,
      limitReached,
      ...(warning === undefined || warning === '' ? {} : { warning: truncate(warning, 2_000) }),
    },
  }
}

function errorResult(message: string): ToolExecutionResult {
  return {
    content: [{ type: 'text', text: truncate(message.trim(), 4_000) }],
    details: { error: truncate(message.trim(), 4_000) },
    isError: true,
  }
}

function normalizePath(value: string): string {
  return value.replaceAll('\\', '/').replace(/^\.\//, '')
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
}

function isExecutableFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile()
  } catch {
    return false
  }
}

function findOnPath(binary: string): string | undefined {
  const path = process.env.PATH
  if (path === undefined) return undefined
  for (const part of path.split(delimiter)) {
    if (part === '') continue
    const candidate = join(part, binary)
    if (isExecutableFile(candidate)) return candidate
  }
  return undefined
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 3)}...`
}
