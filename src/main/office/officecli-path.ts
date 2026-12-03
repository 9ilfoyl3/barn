import { app } from 'electron'
import { join } from 'node:path'
import type { OfficeCliTarget } from '../../../scripts/officecli-assets'

export function officeCliTarget(): OfficeCliTarget {
  return `${process.platform}-${process.arch}` as OfficeCliTarget
}

export function resolveOfficeCliBinary(): string {
  const target = officeCliTarget()
  const binary = process.platform === 'win32' ? 'officecli.exe' : 'officecli'
  return app.isPackaged
    ? join(process.resourcesPath, 'officecli', target, binary)
    : join(app.getAppPath(), 'resources', 'officecli', target, binary)
}
