import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { z } from 'zod'
import type { OfficeCliExecutor, OfficeCliRunResult } from './officecli-executor'
import type { OfficeFileService } from './office-file-service'
import { OfficeError } from './office-errors'

export const OFFICE_FORMATS = ['docx', 'pptx', 'xlsx'] as const
export type OfficeFormat = (typeof OFFICE_FORMATS)[number]
export type OfficeInspectMode = 'text' | 'annotated' | 'outline' | 'stats' | 'issues'

export interface OfficeCliEnvelope<T = unknown> {
  success: boolean
  data: T
  message?: string
  warnings?: Array<{ code?: string; message: string }>
}

export interface OfficeInspectOptions {
  start?: number
  end?: number
  limit?: number
}

export interface OfficeOperation {
  command: 'add' | 'set' | 'remove' | 'move' | 'swap'
  path?: string
  parent?: string
  type?: string
  props?: Record<string, string | number | boolean>
  to?: string
  from?: string
  selector?: string
  path2?: string
  index?: number
  after?: string
  before?: string
}

export interface OfficeMutationResult {
  path: string
  action: 'created' | 'updated'
  format: OfficeFormat
  title: string
}

export interface OfficeRenderOptions {
  pages?: number[]
  maxPages?: number
  maxWidth?: number
}

export interface OfficeRenderedPage {
  page: number
  htmlPath: string
}

const envelopeSchema = z.object({
  success: z.boolean(),
  data: z.unknown(),
  message: z.string().optional(),
  warnings: z.array(z.object({ code: z.string().optional(), message: z.string() })).optional(),
})

export class OfficeCliService {
  constructor(
    private readonly executor: OfficeCliExecutor,
    private readonly files: OfficeFileService,
    private readonly privateTempRoot: string,
  ) {}

  async inspect<T = unknown>(
    path: string,
    mode: OfficeInspectMode,
    options: OfficeInspectOptions = {},
    signal?: AbortSignal,
  ): Promise<OfficeCliEnvelope<T>> {
    assertOfficeFormat(path)
    const args = ['view', path, mode, '--json']
    if (options.start !== undefined) args.push('--start', String(options.start))
    if (options.end !== undefined) args.push('--end', String(options.end))
    if (options.limit !== undefined) args.push('--limit', String(options.limit))
    return this.runJson<T>(args, path, signal)
  }

  async validate(path: string, signal?: AbortSignal): Promise<OfficeCliEnvelope> {
    assertOfficeFormat(path)
    return this.runJson(['validate', path, '--json'], path, signal)
  }

  async create(input: {
    format: OfficeFormat
    targetPath: string
    templatePath?: string
    overwrite: boolean
    signal?: AbortSignal
  }): Promise<OfficeMutationResult> {
    assertFormatMatchesPath(input.format, input.targetPath)
    const result = await this.files.createAtomic({
      targetPath: input.targetPath,
      overwrite: input.overwrite,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
      create: async (workingPath) => {
        if (input.templatePath !== undefined) {
          await copyFile(input.templatePath, workingPath)
          return
        }
        await this.runJson(['create', workingPath, '--json'], workingPath, input.signal)
      },
      validate: async (workingPath) => {
        await this.validate(workingPath, input.signal)
      },
    })
    return mutationResult(input.targetPath, result.action)
  }

  async apply(input: {
    sourcePath: string
    targetPath: string
    operations: OfficeOperation[]
    signal?: AbortSignal
  }): Promise<OfficeMutationResult> {
    assertOfficeFormat(input.sourcePath)
    assertOfficeFormat(input.targetPath)
    const result = await this.files.mutateAtomic({
      sourcePath: input.sourcePath,
      targetPath: input.targetPath,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
      apply: async (workingPath) => {
        const batchPath = join(this.privateTempRoot, `office-batch-${randomUUID()}.json`)
        try {
          await mkdir(this.privateTempRoot, { recursive: true, mode: 0o700 })
          await writeFile(batchPath, JSON.stringify(input.operations), 'utf8')
          await this.runJson([
            'batch', workingPath,
            '--input', batchPath,
            '--stop-on-error',
            '--json',
          ], workingPath, input.signal, 180_000)
        } finally {
          await rm(batchPath, { force: true })
        }
      },
      validate: async (workingPath) => {
        await this.validate(workingPath, input.signal)
      },
    })
    return mutationResult(input.targetPath, result.action)
  }

  async merge(input: {
    templatePath: string
    targetPath: string
    data: Record<string, unknown>
    signal?: AbortSignal
  }): Promise<OfficeMutationResult> {
    assertOfficeFormat(input.templatePath)
    assertOfficeFormat(input.targetPath)
    const result = await this.files.mutateAtomic({
      sourcePath: input.templatePath,
      targetPath: input.targetPath,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
      apply: async (workingPath) => {
        const dataPath = join(this.privateTempRoot, `office-merge-${randomUUID()}.json`)
        try {
          await mkdir(this.privateTempRoot, { recursive: true, mode: 0o700 })
          await writeFile(dataPath, JSON.stringify(input.data), 'utf8')
          await this.runJson(['merge', workingPath, workingPath, '--data', dataPath, '--json'], workingPath, input.signal)
        } finally {
          await rm(dataPath, { force: true })
        }
      },
      validate: async (workingPath) => {
        await this.validate(workingPath, input.signal)
      },
    })
    return mutationResult(input.targetPath, result.action)
  }

  async renderHtml(input: {
    path: string
    page?: number
    signal?: AbortSignal
  }): Promise<string> {
    assertOfficeFormat(input.path)
    const output = join(this.privateTempRoot, `office-preview-${randomUUID()}.html`)
    await mkdir(this.privateTempRoot, { recursive: true, mode: 0o700 })
    const args = ['view', input.path, 'html', '-o', output, '--json']
    if (input.page !== undefined && extname(input.path).toLowerCase() !== '.xlsx') {
      args.push('--page', String(input.page))
    }
    const result = await this.runJson<string>(args, input.path, input.signal, 180_000)
    if (typeof result.data === 'string' && result.data.length > 0) return result.data
    return output
  }

  async renderScreenshot(input: {
    path: string
    page?: number
    outputPath: string
    signal?: AbortSignal
  }): Promise<string> {
    assertOfficeFormat(input.path)
    const args = ['view', input.path, 'screenshot', '-o', input.outputPath, '--json']
    if (input.page !== undefined) args.push('--page', String(input.page))
    const result = await this.runJson<string>(args, input.path, input.signal, 180_000)
    return typeof result.data === 'string' ? result.data : input.outputPath
  }

  private async runJson<T = unknown>(
    args: string[],
    cwdPath: string,
    signal?: AbortSignal,
    timeoutMs = 120_000,
  ): Promise<OfficeCliEnvelope<T>> {
    const cwd = dirname(cwdPath)
    const result = await this.executor.run(args, {
      cwd,
      timeoutMs,
      maxOutputBytes: 10_000_000,
      ...(signal === undefined ? {} : { signal }),
    })
    return parseOfficeResult<T>(result)
  }
}

function parseOfficeResult<T>(result: OfficeCliRunResult): OfficeCliEnvelope<T> {
  if (result.aborted) throw new OfficeError('aborted', 'Office editing was cancelled.')
  if (result.timedOut) throw new OfficeError('timeout', 'Office editing took too long and was stopped.')

  let parsed: OfficeCliEnvelope<T> | undefined
  const text = result.stdout.trim()
  if (text.length > 0) {
    try {
      parsed = envelopeSchema.parse(JSON.parse(text)) as OfficeCliEnvelope<T>
    } catch {
      parsed = undefined
    }
  }

  if (result.exitCode !== 0 || parsed === undefined || parsed.success === false) {
    const detail = parsed?.message
      || parsed?.warnings?.map((warning) => warning.message).join('; ')
      || result.stderr.trim()
      || result.stdout.trim()
      || `OfficeCLI exited with code ${result.exitCode ?? 'unknown'}`
    if (isOfficeRendererCrash(detail)) {
      throw new OfficeError(
        'render_unavailable',
        'Office preview could not finish because its local renderer stopped unexpectedly. The file was not changed; retry the preview or use the Office tools again.',
        detail,
      )
    }
    if (/file[_ ]?locked|held by resident|another process/i.test(detail)) {
      throw new OfficeError('file_locked', 'Close the file in Word, PowerPoint, Excel, or WPS and try again.', detail)
    }
    if (/validat|schema|invalid/i.test(detail)) {
      throw new OfficeError('validation_failed', 'The edited file failed validation and the original was not changed.', detail)
    }
    throw new OfficeError('invalid_document', detail, detail)
  }
  return parsed
}

function isOfficeRendererCrash(detail: string): boolean {
  return /soffice|libreoffice|browser process|render(?:er)? (?:crashed|stopped|exited)|unexpectedly exited|sig(?:abrt|segv|bus)|core dumped/i.test(detail)
}

export function assertOfficeFormat(path: string): OfficeFormat {
  const extension = extname(path).toLowerCase().slice(1)
  if (!OFFICE_FORMATS.includes(extension as OfficeFormat)) {
    throw new OfficeError('unsupported_format', 'Barn supports modern DOCX, PPTX, and XLSX files only.')
  }
  return extension as OfficeFormat
}

function assertFormatMatchesPath(format: OfficeFormat, path: string): void {
  const actual = assertOfficeFormat(path)
  if (actual !== format) {
    throw new OfficeError('unsupported_format', `The output path must end with .${format}.`)
  }
}

function mutationResult(path: string, action: 'created' | 'updated'): OfficeMutationResult {
  return {
    path,
    action,
    format: assertOfficeFormat(path),
    title: path.split(/[\\/]/).at(-1) ?? path,
  }
}
