import { randomUUID } from 'node:crypto'
import { chmod, copyFile, mkdir, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'

export interface AtomicMutationInput {
  sourcePath: string
  targetPath: string
  apply(workingPath: string): Promise<void>
  validate(workingPath: string): Promise<void>
  signal?: AbortSignal
}

export interface AtomicCreateInput {
  targetPath: string
  create(workingPath: string): Promise<void>
  validate(workingPath: string): Promise<void>
  overwrite: boolean
  signal?: AbortSignal
}

export interface AtomicMutationResult {
  path: string
  action: 'created' | 'updated'
}

export class OfficeFileService {
  async mutateAtomic(input: AtomicMutationInput): Promise<AtomicMutationResult> {
    const sourceInfo = await stat(input.sourcePath)
    if (!sourceInfo.isFile()) throw new Error(`Not a file: ${input.sourcePath}`)
    if (input.signal?.aborted) throw new Error('Office editing was cancelled.')

    const targetExisted = await exists(input.targetPath)
    const workingPath = siblingTempPath(input.targetPath)
    try {
      await copyFile(input.sourcePath, workingPath)
      await chmod(workingPath, sourceInfo.mode & 0o777)
      input.signal?.throwIfAborted()
      await input.apply(workingPath)
      input.signal?.throwIfAborted()
      await input.validate(workingPath)

      const currentInfo = await stat(input.sourcePath)
      if (currentInfo.size !== sourceInfo.size || currentInfo.mtimeMs !== sourceInfo.mtimeMs) {
        throw new Error(`File changed while Barn was editing it: ${input.sourcePath}`)
      }

      await replaceFile(workingPath, input.targetPath)
      return {
        path: input.targetPath,
        action: input.targetPath === input.sourcePath || targetExisted ? 'updated' : 'created',
      }
    } finally {
      await rm(workingPath, { force: true })
    }
  }

  async createAtomic(input: AtomicCreateInput): Promise<AtomicMutationResult> {
    if (input.signal?.aborted) throw new Error('Office editing was cancelled.')
    await mkdir(dirname(input.targetPath), { recursive: true, mode: 0o700 })
    const targetExisted = await exists(input.targetPath)
    if (targetExisted && !input.overwrite) throw new Error(`File already exists: ${input.targetPath}`)

    const workingPath = siblingTempPath(input.targetPath)
    try {
      await input.create(workingPath)
      input.signal?.throwIfAborted()
      await input.validate(workingPath)
      await replaceFile(workingPath, input.targetPath)
      return { path: input.targetPath, action: targetExisted ? 'updated' : 'created' }
    } finally {
      await rm(workingPath, { force: true })
    }
  }
}

function siblingTempPath(targetPath: string): string {
  const extension = extname(targetPath)
  const stem = basename(targetPath, extension)
  return join(dirname(targetPath), `.${stem}.barn-office-${randomUUID()}${extension}`)
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

async function replaceFile(source: string, target: string): Promise<void> {
  try {
    await rename(source, target)
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : ''
    if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'EACCES') throw error
    await rm(target, { force: true })
    await rename(source, target)
  }
}
