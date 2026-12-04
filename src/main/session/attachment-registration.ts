import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { storedAttachmentFileName } from '../../shared/attachments'
import type { AttachmentDescriptor } from '../../shared/models'

/**
 * Files are copied into Barn's managed attachment store so previews and
 * snapshots are stable. Directories remain live workspace references because
 * the Agent reads their original path in place.
 */
export async function registerAttachmentPaths(
  sourcePaths: readonly string[],
  sessionId: string,
  attachmentsRoot: string,
): Promise<AttachmentDescriptor[]> {
  const sessionDirectory = join(attachmentsRoot, sessionId)
  let sessionDirectoryReady = false
  const ensureSessionDirectory = async (): Promise<void> => {
    if (sessionDirectoryReady) return
    await mkdir(sessionDirectory, { recursive: true, mode: 0o700 })
    sessionDirectoryReady = true
  }
  return Promise.all(sourcePaths.map(async (sourcePath) => {
    const name = basename(sourcePath)
    const destination = join(sessionDirectory, storedAttachmentFileName(randomUUID(), name))
    const sourceInfo = await stat(sourcePath)
    if (sourceInfo.isDirectory()) {
      return { name, path: sourcePath, size: 0, kind: 'directory' as const }
    }
    await ensureSessionDirectory()
    await copyFile(sourcePath, destination)
    const info = await stat(destination)
    return {
      name,
      path: sourcePath,
      previewPath: destination,
      size: info.size,
      kind: 'file' as const,
    }
  }))
}
