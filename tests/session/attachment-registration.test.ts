import { access, mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { registerAttachmentPaths } from '../../src/main/session/attachment-registration'

describe('attachment registration', () => {
  it('keeps folders as live path references without recursively copying them', async () => {
    const root = await mkdtemp(join(tmpdir(), 'barn-attachment-reference-'))
    const attachmentsRoot = join(root, 'attachments')
    const project = join(root, 'law-agent-lite-frontend')
    const nested = join(project, 'node_modules', 'example')
    await mkdir(nested, { recursive: true })
    await writeFile(join(project, 'package.json'), '{"name":"frontend"}')
    await writeFile(join(nested, 'index.js'), 'module.exports = 1')

    const [descriptor] = await registerAttachmentPaths([project], 'session-1', attachmentsRoot)

    expect(descriptor).toEqual({
      name: 'law-agent-lite-frontend',
      path: project,
      size: 0,
      kind: 'directory',
    })
    await expect(access(join(attachmentsRoot, 'session-1'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('continues to snapshot individual files for stable previews', async () => {
    const root = await mkdtemp(join(tmpdir(), 'barn-attachment-file-'))
    const attachmentsRoot = join(root, 'attachments')
    const source = join(root, 'notes.md')
    await writeFile(source, 'stable content')

    const [descriptor] = await registerAttachmentPaths([source], 'session-2', attachmentsRoot)

    expect(descriptor?.kind).toBe('file')
    expect(descriptor?.path).toBe(source)
    expect(descriptor?.previewPath).toBeDefined()
    expect(await readFile(descriptor!.previewPath!, 'utf8')).toBe('stable content')
  })
})
