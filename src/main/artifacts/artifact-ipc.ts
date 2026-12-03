import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import { isDeniedPath } from '../tools/workspace-path-policy'

export function registerArtifactIpc(
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean,
  accessRoots: readonly string[],
): void {
  const resolveArtifact = async (value: unknown): Promise<string> => {
    const path = await realpath(z.string().min(1).max(4_000).parse(value))
    if (isDeniedPath(path)) throw new Error('Access to this path is denied')
    const info = await stat(path)
    if (!info.isFile()) throw new Error('Artifact is not a file')
    const canonicalRoots = await Promise.all(accessRoots.map(async (root) => realpath(root).catch(() => root)))
    const allowed = canonicalRoots.some((root) => {
      const rel = relative(root, path)
      return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
    })
    if (!allowed) throw new Error('Artifact is outside the authorized file scope')
    return path
  }

  ipcMain.handle('artifacts:open', async (event, path) => {
    if (!isTrustedSender(event)) throw new Error('Untrusted sender')
    const resolved = await resolveArtifact(path)
    const error = await shell.openPath(resolved)
    if (error !== '') throw new Error(error)
  })

  ipcMain.handle('artifacts:reveal', async (event, path) => {
    if (!isTrustedSender(event)) throw new Error('Untrusted sender')
    shell.showItemInFolder(await resolveArtifact(path))
  })
}
