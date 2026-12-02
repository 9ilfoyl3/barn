import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { AccessMode, PermissionPolicy } from '../../shared/models'

export const ACCESS_MODES: readonly AccessMode[] = ['recommended', 'full']
export const DEFAULT_ACCESS_MODE: AccessMode = 'recommended'

/**
 * Both modes grant complete user-file access. The mode changes how often Barn
 * asks before external or destructive work, not which ordinary user files are
 * visible. Credential and system locations remain denied by path policy.
 */
const ACCESS_POLICIES: Record<AccessMode, PermissionPolicy> = {
  recommended: {
    localRead: 'allow',
    workspaceWrite: 'allow',
    externalRead: 'allow',
    externalWrite: 'ask',
    destructive: 'ask',
  },
  full: {
    localRead: 'allow',
    workspaceWrite: 'allow',
    externalRead: 'allow',
    externalWrite: 'allow',
    destructive: 'allow',
  },
}

export function accessPolicyFor(mode: AccessMode): PermissionPolicy {
  return { ...ACCESS_POLICIES[mode] }
}

export function requireAccessMode(value: string): AccessMode {
  if (!ACCESS_MODES.includes(value as AccessMode)) throw new Error(`Unknown access mode: ${value}`)
  return value as AccessMode
}

/**
 * The user's own files, without making the whole system disk a first-class
 * root. The home directory covers the standard user folders; mounted volumes
 * cover external drives such as D: on Windows and /Volumes on macOS.
 */
export function resolveUserFileRoots(): string[] {
  const home = canonicalDirectory(homedir())
  const roots = new Set<string>([home])

  if (process.platform === 'win32') {
    for (const letter of 'DEFGHIJKLMNOPQRSTUVWXYZ') {
      addExistingDirectory(roots, `${letter}:\\`)
    }
    return [...roots]
  }

  if (process.platform === 'darwin') {
    addChildDirectories(roots, '/Volumes', new Set(['Macintosh HD']))
    return [...roots]
  }

  if (process.platform === 'linux') {
    const user = process.env.USER
    if (user !== undefined && user !== '') {
      addChildDirectories(roots, join('/media', user))
      addChildDirectories(roots, join('/run/media', user))
    }
    addChildDirectories(roots, '/mnt')
  }

  return [...roots]
}

function addChildDirectories(roots: Set<string>, parent: string, skip: ReadonlySet<string> = new Set()): void {
  let entries
  try {
    entries = readdirSync(parent, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || skip.has(entry.name)) continue
    addExistingDirectory(roots, join(parent, entry.name))
  }
}

function canonicalDirectory(path: string): string {
  try {
    return realpathSync.native(path)
  } catch {
    return resolve(path)
  }
}

function addExistingDirectory(roots: Set<string>, path: string): void {
  try {
    if (!existsSync(path) || !statSync(path).isDirectory()) return
    roots.add(canonicalDirectory(path))
  } catch {
    // A drive or removable volume can disappear between the checks; it is not a root then.
  }
}
