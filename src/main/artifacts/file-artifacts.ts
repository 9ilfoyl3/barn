import { extname, isAbsolute } from 'node:path'
import { z } from 'zod'

export interface FileArtifact {
  type: 'file'
  path: string
  action: 'created' | 'updated'
  format: string
  title: string
}

const fileArtifactSchema = z.object({
  type: z.literal('file'),
  path: z.string().min(1).max(4_000).refine(isAbsolute, 'File artifact path must be absolute'),
  action: z.enum(['created', 'updated']),
  format: z.string().min(1).max(32),
  title: z.string().min(1).max(500),
}).strict()

export function fileArtifactFromToolResult(result: { details: unknown; isError?: boolean | undefined }): FileArtifact | undefined {
  if (result.isError === true) return undefined
  if (typeof result.details !== 'object' || result.details === null || !('artifact' in result.details)) return undefined
  return parseFileArtifact((result.details as { artifact?: unknown }).artifact)
}

export function parseFileArtifact(value: unknown): FileArtifact | undefined {
  const artifact = typeof value === 'object' && value !== null && 'artifact' in value
    ? (value as { artifact?: unknown }).artifact
    : value
  const parsed = fileArtifactSchema.safeParse(artifact)
  return parsed.success ? parsed.data : undefined
}

export function fileArtifactDetails(path: string, action: 'created' | 'updated'): FileArtifact {
  return {
    type: 'file',
    path,
    action,
    format: extname(path).slice(1).toLowerCase() || 'file',
    title: path.split(/[\\/]/).at(-1) ?? path,
  }
}
