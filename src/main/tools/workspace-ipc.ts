import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import type { WorkspaceUndoStore } from './workspace-undo-store'

export function registerWorkspaceIpc(
  undoStore: WorkspaceUndoStore,
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean,
): void {
  ipcMain.handle('workspace:undo-changes', (event, input: unknown) => {
    requireTrusted(event, isTrustedSender)
    const changeIds = z.array(z.string().min(1).max(200)).min(1).max(200).parse(input)
    return undoStore.restore(changeIds)
  })
}

function requireTrusted(
  event: IpcMainInvokeEvent,
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean,
): void {
  if (!isTrustedSender(event)) throw new Error('Untrusted IPC sender')
}
