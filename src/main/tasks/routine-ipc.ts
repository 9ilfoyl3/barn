import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import type { RoutineStore } from './routine-store'

const idSchema = z.string().uuid()
const listSchema = z.object({
  limit: z.number().int().min(1).max(100).optional(),
  before: z.object({
    createdAt: z.string().trim().min(1).max(80),
    id: z.string().uuid(),
  }).strict().optional(),
}).strict().optional()

export function registerRoutineIpc(
  routines: RoutineStore,
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean,
): void {
  ipcMain.handle('routines:list', (event, input: unknown) => {
    requireTrusted(event, isTrustedSender)
    return routines.listPage(listSchema.parse(input))
  })

  ipcMain.handle('routines:acknowledge', (event, id: unknown) => {
    requireTrusted(event, isTrustedSender)
    return routines.acknowledge(idSchema.parse(id))
  })

  routines.onEvent((routineEvent) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('routines:event', routineEvent)
    }
  })
}

function requireTrusted(
  event: IpcMainInvokeEvent,
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean,
): void {
  if (!isTrustedSender(event)) throw new Error('Untrusted IPC sender')
}
