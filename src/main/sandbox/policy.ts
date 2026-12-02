import { homedir } from 'node:os'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { credentialDenyPaths } from '../access/denied-paths'
import type { SandboxMode, SandboxPolicy } from './types'

export interface PolicyInput {
  mode: SandboxMode
  workspaceRoot: string
  outputRoot: string
  privateTempRoot: string
  additionalReadRoots?: readonly string[]
  additionalWriteRoots?: readonly string[]
  timeoutMs?: number
  maxOutputBytes?: number
}

export function resolveSandboxPolicy(input: PolicyInput): SandboxPolicy {
  const workspaceRoot = canonicalPath(input.workspaceRoot)
  const outputRoot = canonicalPath(input.outputRoot)
  const privateTempRoot = canonicalPath(input.privateTempRoot)
  const readRoots = uniquePaths([workspaceRoot, outputRoot, privateTempRoot, ...(input.additionalReadRoots ?? [])])
  const writeRoots = [privateTempRoot]

  if (input.mode === 'output-write') writeRoots.push(outputRoot)
  if (input.mode === 'workspace-write') writeRoots.push(outputRoot, workspaceRoot)
  writeRoots.push(...uniquePaths(input.additionalWriteRoots ?? []))

  return {
    mode: input.mode,
    workspaceRoot,
    outputRoot,
    privateTempRoot,
    readRoots,
    writeRoots: uniquePaths(writeRoots),
    denyPaths: credentialDenyPaths(homedir()).map(canonicalPath),
    network: 'deny',
    timeoutMs: input.timeoutMs ?? 120_000,
    maxOutputBytes: input.maxOutputBytes ?? 1_000_000,
  }
}

function canonicalPath(path: string): string {
  try {
    return realpathSync.native(path)
  } catch {
    return resolve(path)
  }
}

function uniquePaths(paths: readonly string[]): string[] {
  return [...new Set(paths.map(canonicalPath))]
}
