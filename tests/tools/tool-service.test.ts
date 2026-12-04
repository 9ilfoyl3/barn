import { mkdir, mkdtemp, readFile, readdir, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { ToolService } from '../../src/main/tools/tool-service'
import { WorkspaceUndoStore } from '../../src/main/tools/workspace-undo-store'
import type { ShellService } from '../../src/main/sandbox/shell-service'
import { AesGcmEventCipher } from '../../src/main/session/event-cipher'
import { SessionStore } from '../../src/main/session/session-store'
import { randomBytes } from 'node:crypto'
import type { SkillService } from '../../src/main/skills/skill-service'
import type { ConnectorService } from '../../src/main/connectors/connector-service'
import type { ConnectorSourceService } from '../../src/main/sources/connector-source-service'
import { BUILT_IN_CONNECTORS } from '../../src/main/connectors/catalog'
import type { AccessMode, ApprovalRequest } from '../../src/shared/models'
import { minimalPdf } from '../fixtures/pdf'

interface ServiceOptions {
  accessRoots?: readonly string[]
  getAccessMode?: () => AccessMode
  getPermissions?: () => {
    request: (input: unknown) => { decision: 'approval_required'; approval: ApprovalRequest }
    waitForDecision: (approvalId: string) => Promise<'approved' | 'denied'>
  }
  shell?: ShellService
  watches?: () => ConnectorSourceService
  workspaceUndo?: WorkspaceUndoStore
}

async function createService(options: ServiceOptions = {}): Promise<{
  service: ToolService
  workspace: string
  output: string
  temp: string
}> {
  const root = await mkdtemp(join(tmpdir(), 'barn-tools-'))
  const workspace = join(root, 'workspace')
  const output = join(root, 'output')
  const temp = join(root, 'temp')
  await Promise.all([mkdir(workspace), mkdir(output), mkdir(temp)])
  return {
    service: new ToolService({
      workspaceRoot: workspace,
      outputRoot: output,
      privateTempRoot: temp,
      ...(options.accessRoots === undefined ? {} : { accessRoots: options.accessRoots }),
      ...(options.getAccessMode === undefined ? {} : { getAccessMode: options.getAccessMode }),
      ...(options.getPermissions === undefined ? {} : { getPermissions: options.getPermissions }),
      ...(options.watches === undefined ? {} : { watches: options.watches }),
      ...(options.workspaceUndo === undefined ? {} : { workspaceUndo: options.workspaceUndo }),
      shell: options.shell ?? ({ run: vi.fn() } as unknown as ShellService),
    }),
    workspace,
    output,
    temp,
  }
}

function approvalRequired(id = '00000000-0000-4000-8000-000000000001') {
  return {
    decision: 'approval_required' as const,
    approval: {
      id,
      kind: 'destructive' as const,
      title: 'Approve action',
      summary: 'Approve the requested action.',
      status: 'pending' as const,
      createdAt: '2026-12-02T00:00:00.000Z',
    },
  }
}

describe('ToolService', () => {
  it('passes mention and semantic trigger rules to connector watches', async () => {
    const createWatch = vi.fn(async (_input: unknown) => ({
      id: '00000000-0000-4000-8000-000000000001',
      name: 'DingTalk · 司法标品研发团队',
      enabled: true,
      config: {
        kind: 'dingtalk',
        connectorId: '00000000-0000-4000-8000-000000000002',
        conversationId: 'cid_launch',
        targetLabel: '司法标品研发团队',
        keywords: [],
        trigger: {
          actors: [],
          keywords: [],
          mentionMe: true,
          semantic: { query: 'Code-related work', minConfidence: 0.7 },
        },
        events: ['messages'],
        pollSeconds: 180,
        origin: 'router',
        purpose: 'analysis',
        mode: 'active',
      },
      createdAt: '2026-12-03T00:00:00.000Z',
      updatedAt: '2026-12-03T00:00:00.000Z',
    }))
    const watches = {
      createWatch,
      listWatches: vi.fn(() => []),
      cancelWatch: vi.fn(),
    } as unknown as ConnectorSourceService
    const { service } = await createService({ watches: () => watches })

    const result = await service.execute('watch_create', {
      provider: 'dingtalk',
      target: '司法标品研发团队',
      actors: [],
      keywords: [],
      mentionMe: true,
      semantic: { query: 'Code-related work', minConfidence: 0.7 },
      purpose: 'analysis',
      instruction: 'Only tell me about code-related messages or mentions.',
    })

    expect(result.isError).not.toBe(true)
    expect(createWatch).toHaveBeenCalledWith(expect.objectContaining({
      mentionMe: true,
      semantic: { query: 'Code-related work', minConfidence: 0.7 },
    }))
  })

  it('discloses only ordinary synchronous tools to the Router', async () => {
    const { service } = await createService()
    const tools = service.listRouterTools()
    const names = tools.map((tool) => tool.name)

    expect(names).toEqual(expect.arrayContaining([
      'read_file',
      'write_file',
      'edit_file',
      'list_dir',
      'search_files',
      'find_files',
      'view_image',
    ]))
    expect(names).not.toContain('shell')
    expect(names).not.toContain('browser_open')
    expect(tools.every((tool) => tool.inputSchema.type === 'object')).toBe(true)
  })

  it('discloses structured Office mutation tools to the Router', async () => {
    const { service } = await createService()
    const names = service.listRouterTools().map((tool) => tool.name)

    expect(names).toEqual(expect.arrayContaining([
      'office_inspect',
      'office_create',
      'office_apply',
      'office_render',
    ]))
  })

  it('returns complete connector capability input schemas to the Worker', async () => {
    const root = await mkdtemp(join(tmpdir(), 'barn-tools-connectors-'))
    await Promise.all([
      mkdir(join(root, 'workspace')),
      mkdir(join(root, 'output')),
      mkdir(join(root, 'temp')),
    ])
    const connectors = {
      listDefinitions: vi.fn(() => [...BUILT_IN_CONNECTORS]),
      list: vi.fn(async () => []),
      call: vi.fn(),
    } as unknown as ConnectorService
    const service = new ToolService({
      workspaceRoot: join(root, 'workspace'),
      outputRoot: join(root, 'output'),
      privateTempRoot: join(root, 'temp'),
      shell: { run: vi.fn() } as unknown as ShellService,
      connectors,
    })

    const result = await service.execute('connector_list', {})
    const payload = JSON.parse(result.content[0]?.type === 'text' ? result.content[0].text : '{}')
    const definitions = payload.definitions as Array<{
      kind: string
      capabilities: Array<{ id: string; inputSchema?: unknown }>
    }>
    for (const definition of definitions) {
      for (const capability of definition.capabilities) {
        expect(capability.inputSchema, `${capability.id} should advertise its argument contract`).toBeDefined()
      }
    }
    const send = definitions
      .find((definition) => definition.kind === 'dingtalk')
      ?.capabilities.find((capability) => capability.id === 'dingtalk.send')
    const emailSend = definitions
      .find((definition) => definition.kind === 'email')
      ?.capabilities.find((capability) => capability.id === 'email.send')
    const githubCreateIssue = definitions
      .find((definition) => definition.kind === 'github')
      ?.capabilities.find((capability) => capability.id === 'github.createIssue')
    const githubAddCollaborator = definitions
      .find((definition) => definition.kind === 'github')
      ?.capabilities.find((capability) => capability.id === 'github.addCollaborator')

    expect(send).toMatchObject({
      requiresApproval: false,
      inputSchema: {
        required: ['content'],
        properties: { content: { type: 'string' } },
      },
    })
    expect(emailSend).toMatchObject({
      inputSchema: {
        additionalProperties: false,
        required: ['to', 'subject'],
        properties: {
          text: { type: 'string' },
          html: { type: 'string' },
        },
      },
    })
    expect(githubCreateIssue).toMatchObject({
      inputSchema: {
        additionalProperties: false,
        required: ['owner', 'repo', 'title'],
        properties: {
          title: { type: 'string' },
          body: { type: 'string' },
        },
      },
    })
    expect(githubAddCollaborator).toMatchObject({
      approval: {
        title: 'Grant repository access',
      },
      inputSchema: {
        additionalProperties: false,
        required: ['owner', 'repo', 'username', 'permission'],
        properties: {
          username: { type: 'string' },
          permission: { type: 'string', enum: ['pull', 'triage', 'push', 'maintain', 'admin'] },
        },
      },
    })
  })

  it('retrieves bounded Session history by sequence, role, and query', async () => {
    const root = await mkdtemp(join(tmpdir(), 'barn-tools-history-'))
    const sessions = new SessionStore(join(root, 'sessions.db'), new AesGcmEventCipher(randomBytes(32)))
    await sessions.initialize()
    const session = sessions.createSession('History')
    sessions.append(session.id, [
      { type: 'agent.message', data: { message: { role: 'user', content: 'Remember the blue launch date', timestamp: Date.now() } } },
      { type: 'agent.message', data: { message: { role: 'assistant', content: 'The launch is Tuesday.', timestamp: Date.now() } } },
      { type: 'agent.message', data: { message: { role: 'user', content: 'Use the green alternative', timestamp: Date.now() } } },
    ])
    await Promise.all([
      mkdir(join(root, 'workspace')),
      mkdir(join(root, 'output')),
      mkdir(join(root, 'temp')),
    ])
    const service = new ToolService({
      workspaceRoot: join(root, 'workspace'),
      outputRoot: join(root, 'output'),
      privateTempRoot: join(root, 'temp'),
      shell: { run: vi.fn() } as unknown as ShellService,
      sessions,
    })

    const ranged = await service.execute('session_history', { startSeq: 1, endSeq: 2 }, { sessionId: session.id })
    expect(ranged.details).toMatchObject({ matched: 2, returned: 2 })
    expect(JSON.parse(ranged.content[0]?.type === 'text' ? ranged.content[0].text : '{}')).toMatchObject({
      messages: [
        { seq: 1, role: 'user', text: 'Remember the blue launch date' },
        { seq: 2, role: 'assistant', text: 'The launch is Tuesday.' },
      ],
    })

    const filtered = await service.execute('session_history', {
      query: 'green',
      role: 'user',
    }, { sessionId: session.id })
    expect(filtered.details).toMatchObject({ matched: 1, returned: 1 })
    expect(filtered.content[0]?.type === 'text' ? filtered.content[0].text : '').toContain('green alternative')
    sessions.close()
  })

  it('lists enabled skills and reads their full instructions through tools', async () => {
    const root = await mkdtemp(join(tmpdir(), 'barn-tools-skills-'))
    await Promise.all([
      mkdir(join(root, 'workspace')),
      mkdir(join(root, 'output')),
      mkdir(join(root, 'temp')),
    ])
    const skillDetail = {
      id: 'skill-1',
      name: 'Weekly review',
      description: 'Summarize the week.',
      source: 'custom' as const,
      enabled: true,
      updatedAt: '2026-11-23T00:00:00.000Z',
      provider: 'barn' as const,
      providerLabel: 'Barn',
      editable: true,
      fileCount: 0,
      instructions: '# Weekly review\n\nList outcomes.',
      files: [],
    }
    const skills = {
      list: vi.fn(() => [skillDetail]),
      get: vi.fn((id: string) => {
        if (id !== skillDetail.id) throw new Error('Unknown skill')
        return skillDetail
      }),
      readFile: vi.fn(() => ({
        path: 'SKILL.md',
        size: 30,
        mediaType: 'text/markdown',
        text: '# Weekly review\n\nList outcomes.',
        truncated: false,
        binary: false,
      })),
    } as unknown as SkillService
    const service = new ToolService({
      workspaceRoot: join(root, 'workspace'),
      outputRoot: join(root, 'output'),
      privateTempRoot: join(root, 'temp'),
      shell: { run: vi.fn() } as unknown as ShellService,
      skills,
    })

    const list = await service.execute('skill_list', {})
    expect(list.content[0]?.type === 'text' ? list.content[0].text : '').toContain('Weekly review')
    const read = await service.execute('skill_read', { id: 'skill-1' })
    expect(read.content[0]?.type === 'text' ? read.content[0].text : '').toContain('List outcomes')
    const file = await service.execute('skill_file', { id: 'skill-1', path: 'SKILL.md' })
    expect(file.content[0]?.type === 'text' ? file.content[0].text : '').toContain('List outcomes')
    await expect(service.execute('skill_read', { id: 'missing' })).resolves.toMatchObject({ isError: true })
  })

  it('reads text with line ranges and metadata', async () => {
    const { service, workspace } = await createService()
    await writeFile(join(workspace, 'notes.txt'), 'one\ntwo\nthree\nfour')

    const result = await service.execute('read_file', {
      path: 'notes.txt',
      startLine: 2,
      lineCount: 2,
    })

    expect(result.content).toEqual([{ type: 'text', text: '2: two\n3: three' }])
    expect(result.details).toMatchObject({ totalLines: 4, truncated: true })
  })

  it('uses a selected working directory as the default tool root', async () => {
    const { service, workspace } = await createService()
    const root = dirname(workspace)
    const working = join(root, 'selected-working-directory')
    await mkdir(working)
    await writeFile(join(working, 'outside.txt'), 'selected directory content')

    await expect(service.execute('read_file', { path: 'outside.txt' }))
      .resolves.toMatchObject({ isError: true })
    const result = await service.execute('read_file', { path: 'outside.txt' }, { workingDirectory: working })
    expect(result).toMatchObject({
      content: [{ type: 'text', text: '1: selected directory content' }],
    })
  })

  it('rejects paths outside managed roots and secret files', async () => {
    const { service, workspace } = await createService()
    const outside = join(tmpdir(), 'barn-outside-secret.txt')
    await writeFile(outside, 'secret').catch(() => undefined)
    await writeFile(join(workspace, '.env'), 'TOKEN=secret')

    await expect(service.execute('read_file', { path: outside }))
      .resolves.toMatchObject({ isError: true })
    await expect(service.execute('read_file', { path: '.env' }))
      .resolves.toMatchObject({ isError: true })
  })

  it('reports binary files rather than decoding them as text', async () => {
    const { service, workspace } = await createService()
    await writeFile(join(workspace, 'roster.pdf'), Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]))

    const result = await service.execute('read_file', { path: 'roster.pdf' })

    expect(result.content[0]?.type).toBe('text')
    expect(result.details).toMatchObject({ binary: true })
  })

  it('returns image content for supported image files', async () => {
    const { service, workspace } = await createService()
    await writeFile(join(workspace, 'photo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    const result = await service.execute('view_image', { path: 'photo.png' })

    expect(result.content).toEqual([{
      type: 'image',
      data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'),
      mimeType: 'image/png',
    }])
  })

  it('searches text files with bounded results', async () => {
    const { service, workspace } = await createService()
    await mkdir(join(workspace, 'docs'))
    await writeFile(join(workspace, 'docs', 'notes.txt'), 'alpha beta\nbeta gamma\nalpha beta')

    const result = await service.execute('search_files', {
      path: '.',
      query: 'alpha',
    })

    expect(result.content).toEqual([{
      type: 'text',
      text: 'docs/notes.txt:1:alpha beta\ndocs/notes.txt:3:alpha beta',
    }])
  })

  it('reports invalid regular expressions as a tool error', async () => {
    const { service } = await createService()

    const result = await service.execute('search_files', {
      path: '.',
      query: '[',
      literal: false,
    })

    expect(result).toMatchObject({ isError: true })
    expect(result.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('Invalid regular expression') })
  })

  it('supports regex, globs, case folding, and context around matches', async () => {
    const { service, workspace } = await createService()
    await mkdir(join(workspace, 'src'))
    await writeFile(join(workspace, 'src', 'app.ts'), 'first\nERROR code 42\nlast\n')
    await writeFile(join(workspace, 'src', 'notes.md'), 'error code 42\n')

    const result = await service.execute('search_files', {
      path: '.',
      query: 'error\\s+code\\s+\\d+',
      literal: false,
      ignoreCase: true,
      glob: 'src/**/*.ts',
      context: 1,
    })

    expect(result).toMatchObject({
      content: [{ type: 'text', text: `src/app.ts:1:first\nsrc/app.ts:2:ERROR code 42\nsrc/app.ts:3:last` }],
      details: { matches: 1, matchingFiles: 1 },
    })
  })

  it('skips gitignored, generated, and sensitive files during content search', async () => {
    const { service, workspace } = await createService()
    await mkdir(join(workspace, 'ignored'), { recursive: true })
    await mkdir(join(workspace, 'node_modules', 'pkg'), { recursive: true })
    await writeFile(join(workspace, '.gitignore'), 'ignored/\n*.log\n')
    await writeFile(join(workspace, 'ignored', 'notes.txt'), 'needle\n')
    await writeFile(join(workspace, 'debug.log'), 'needle\n')
    await writeFile(join(workspace, '.env'), 'TOKEN=needle\n')
    await writeFile(join(workspace, 'node_modules', 'pkg', 'index.js'), 'needle\n')

    const result = await service.execute('search_files', { path: '.', query: 'needle' })

    expect(result).toMatchObject({
      content: [{ type: 'text', text: 'No matches for "needle"' }],
      details: { matches: 0, skipped: expect.any(Number) },
    })
  })

  it('finds files by glob without traversing ignored directories', async () => {
    const { service, workspace } = await createService()
    await mkdir(join(workspace, 'src'), { recursive: true })
    await mkdir(join(workspace, 'ignored'), { recursive: true })
    await writeFile(join(workspace, '.gitignore'), 'ignored/\n')
    await writeFile(join(workspace, 'src', 'app.ts'), 'export {}\n')
    await writeFile(join(workspace, 'src', 'readme.md'), '# Notes\n')
    await writeFile(join(workspace, 'ignored', 'hidden.ts'), 'export {}\n')

    const result = await service.execute('find_files', {
      path: '.',
      pattern: '**/*.ts',
    })

    expect(result).toMatchObject({
      content: [{ type: 'text', text: 'src/app.ts' }],
      details: { matches: 1 },
    })
  })

  it('extracts document text from text files and PDFs', async () => {
    const { service, workspace } = await createService()
    await writeFile(join(workspace, 'notes.md'), '# Notes\n劳动合同\n')
    await writeFile(join(workspace, 'contract.pdf'), minimalPdf('Labor Contract'))

    const text = await service.execute('read_document_text', { path: 'notes.md' })
    expect(text.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('劳动合同') })

    const pdf = await service.execute('read_document_text', { path: 'contract.pdf' })
    expect(pdf).toMatchObject({
      content: [{ type: 'text', text: expect.stringContaining('Labor Contract') }],
      details: { kind: 'pdf', hasText: true, pages: 1 },
    })
  })

  it('returns multiple images for multimodal inspection', async () => {
    const { service, workspace } = await createService()
    await writeFile(join(workspace, 'a.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    await writeFile(join(workspace, 'b.jpg'), Buffer.from([0xff, 0xd8, 0xff]))

    const result = await service.execute('view_images', { paths: ['a.png', 'b.jpg'] })

    expect(result.content).toHaveLength(2)
    expect(result.content).toMatchObject([
      { type: 'image', mimeType: 'image/png' },
      { type: 'image', mimeType: 'image/jpeg' },
    ])
    expect(result.details).toMatchObject({ count: 2 })
  })

  it('renders PDF pages for multimodal inspection', async () => {
    const { service, workspace } = await createService()
    await writeFile(join(workspace, 'contract.pdf'), minimalPdf('Labor Contract'))

    const result = await service.execute('view_document_pages', { path: 'contract.pdf', pages: [1] })

    expect(result.content).toHaveLength(1)
    expect(result.content[0]).toMatchObject({ type: 'image', mimeType: 'image/png' })
    expect(result.details).toMatchObject({ pages: [1], totalPages: 1 })
  })

  it('reads and writes files in the user file roots', async () => {
    const userRoot = await mkdtemp(join(tmpdir(), 'barn-tools-user-root-'))
    const contract = join(userRoot, '劳动合同.txt')
    await writeFile(contract, '劳动合同 甲方 乙方\n')
    const { service } = await createService({ accessRoots: [userRoot] })

    const read = await service.execute('read_file', { path: contract })
    expect(read.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('劳动合同 甲方 乙方') })

    const write = await service.execute('write_file', {
      path: join(userRoot, '整理后', '副本.txt'),
      content: 'ok\n',
    })
    expect(write).toMatchObject({
      content: [{ type: 'text', text: expect.stringContaining('Successfully wrote') }],
      details: { created: true },
    })
  })

  it('asks before overwriting an existing file in recommended mode', async () => {
    const userRoot = await mkdtemp(join(tmpdir(), 'barn-tools-overwrite-'))
    const target = join(userRoot, 'report.txt')
    await writeFile(target, 'old\n')
    const request = vi.fn(() => approvalRequired())
    const waitForDecision = vi.fn(async () => 'denied' as const)
    const { service } = await createService({
      accessRoots: [userRoot],
      getPermissions: () => ({ request, waitForDecision }),
    })

    const result = await service.execute('write_file', { path: target, content: 'new\n' })

    expect(result).toMatchObject({ isError: true })
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ kind: 'destructive' }))
    expect(waitForDecision).toHaveBeenCalled()
    expect(await readFile(target, 'utf8')).toBe('old\n')
  })

  it('does not ask before overwriting in full access mode', async () => {
    const userRoot = await mkdtemp(join(tmpdir(), 'barn-tools-full-access-'))
    const target = join(userRoot, 'report.txt')
    await writeFile(target, 'old\n')
    const request = vi.fn(() => approvalRequired())
    const waitForDecision = vi.fn(async () => 'approved' as const)
    const { service } = await createService({
      accessRoots: [userRoot],
      getAccessMode: () => 'full',
      getPermissions: () => ({ request, waitForDecision }),
    })

    const result = await service.execute('write_file', { path: target, content: 'new\n' })

    expect(result).toMatchObject({ details: { created: false } })
    expect(request).not.toHaveBeenCalled()
    expect(await readFile(target, 'utf8')).toBe('new\n')
  })

  it('asks before a destructive shell command in recommended mode', async () => {
    const run = vi.fn()
    const request = vi.fn(() => approvalRequired())
    const waitForDecision = vi.fn(async () => 'denied' as const)
    const { service } = await createService({
      getPermissions: () => ({ request, waitForDecision }),
      shell: { run } as unknown as ShellService,
    })

    const result = await service.execute('shell', { command: 'rm -rf notes.txt' })

    expect(result).toMatchObject({ isError: true })
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ kind: 'destructive' }))
    expect(run).not.toHaveBeenCalled()
  })

  it('rejects LibreOffice conversion commands even in full access mode', async () => {
    const run = vi.fn()
    const { service } = await createService({
      getAccessMode: () => 'full',
      shell: { run } as unknown as ShellService,
    })

    const result = await service.execute('shell', {
      command: 'soffice --headless --convert-to pdf report.docx',
    })

    expect(result).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: expect.stringContaining('office_*') }],
    })
    expect(run).not.toHaveBeenCalled()
  })

  it('does not ask before simple new-path shell setup in recommended mode', async () => {
    const run = vi.fn(async ({ command }: { command: string }) => ({
      command,
      cwd: '.',
      exitCode: 0,
      stdout: '',
      stderr: '',
      timedOut: false,
      aborted: false,
      sandbox: { backend: 'test', mode: 'workspace-write' },
    }))
    const request = vi.fn(() => approvalRequired())
    const waitForDecision = vi.fn(async () => 'denied' as const)
    const { service } = await createService({
      getAccessMode: () => 'recommended',
      getPermissions: () => ({ request, waitForDecision }),
      shell: { run } as unknown as ShellService,
    })

    const mkdir = await service.execute('shell', { command: 'mkdir -p reports' })
    const touch = await service.execute('shell', { command: 'touch reports/new.txt' })

    expect(mkdir).not.toMatchObject({ isError: true })
    expect(touch).not.toMatchObject({ isError: true })
    expect(request).not.toHaveBeenCalled()
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('writes new text files inside the managed workspace and creates parents', async () => {
    const { service, workspace } = await createService()

    const result = await service.execute('write_file', {
      path: 'drafts/report.txt',
      content: 'first draft\n',
    })

    expect(result).toMatchObject({
      content: [{ type: 'text', text: expect.stringContaining('Successfully wrote') }],
      details: { created: true, bytes: 12 },
    })
    expect(await readFile(join(workspace, 'drafts', 'report.txt'), 'utf8')).toBe('first draft\n')
    expect(await readdir(join(workspace, 'drafts'))).toEqual(['report.txt'])
  })

  it('rejects writes outside managed roots and to sensitive paths', async () => {
    const { service } = await createService()

    await expect(service.execute('write_file', { path: '../escape.txt', content: 'no' }))
      .resolves.toMatchObject({ isError: true })
    await expect(service.execute('write_file', { path: '.env', content: 'TOKEN=no' }))
      .resolves.toMatchObject({ isError: true })
  })

  it('reports change statistics and an undo id for file edits', async () => {
    const workspaceUndo = new WorkspaceUndoStore()
    const { service, workspace } = await createService({ workspaceUndo })
    const path = join(workspace, 'notes.txt')
    await writeFile(path, 'title\nold one\nmiddle\nold two\n')

    const result = await service.execute('edit_file', {
      path: 'notes.txt',
      edits: [
        { oldText: 'old one', newText: 'new one\ncontinued' },
        { oldText: 'old two', newText: 'new two' },
      ],
    })

    expect(result).toMatchObject({
      details: {
        changes: [{
          displayPath: 'notes.txt',
          additions: 3,
          deletions: 2,
          changeId: expect.stringMatching(/^workspace-undo:/),
        }],
      },
    })
    const changeId = (result.details as { changes: Array<{ changeId: string }> }).changes[0]?.changeId
    expect(changeId).toBeDefined()
    const undo = await workspaceUndo.restore([changeId!])
    expect(undo.failed).toEqual([])
    expect(await readFile(path, 'utf8')).toBe('title\nold one\nmiddle\nold two\n')
  })

  it('applies multiple exact edits and preserves CRLF line endings', async () => {
    const { service, workspace } = await createService()
    const path = join(workspace, 'notes.txt')
    await writeFile(path, 'title\r\nold one\r\nmiddle\r\nold two\r\n')

    const result = await service.execute('edit_file', {
      path: 'notes.txt',
      edits: [
        { oldText: 'old one', newText: 'new one\ncontinued' },
        { oldText: 'old two', newText: 'new two' },
      ],
    })

    expect(result).toMatchObject({
      content: [{ type: 'text', text: expect.stringContaining('Successfully applied 2 edits') }],
      details: { edits: 2 },
    })
    expect(await readFile(path, 'utf8')).toBe('title\r\nnew one\r\ncontinued\r\nmiddle\r\nnew two\r\n')
  })

  it('preserves a UTF-8 BOM while editing', async () => {
    const { service, workspace } = await createService()
    const path = join(workspace, 'bom.txt')
    await writeFile(path, '\uFEFFalpha\n')

    await service.execute('edit_file', {
      path: 'bom.txt',
      edits: [{ oldText: 'alpha', newText: 'beta' }],
    })

    expect(await readFile(path, 'utf8')).toBe('\uFEFFbeta\n')
  })

  it('rejects overlapping edits before writing', async () => {
    const { service, workspace } = await createService()
    const path = join(workspace, 'overlap.txt')
    await writeFile(path, 'abcdef')

    const result = await service.execute('edit_file', {
      path: 'overlap.txt',
      edits: [
        { oldText: 'abc', newText: 'x' },
        { oldText: 'cde', newText: 'y' },
      ],
    })

    expect(result).toMatchObject({ isError: true })
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('overlap') })
    expect(await readFile(path, 'utf8')).toBe('abcdef')
  })

  it('rejects writes through a symlink that escapes the managed workspace', async () => {
    const { service, workspace } = await createService()
    const outside = await mkdtemp(join(tmpdir(), 'barn-tools-outside-'))
    await symlink(outside, join(workspace, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')

    const result = await service.execute('write_file', {
      path: 'linked/escape.txt',
      content: 'should not exist',
    })

    expect(result).toMatchObject({ isError: true })
    await expect(readFile(join(outside, 'escape.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects ambiguous or non-matching edits without changing the file', async () => {
    const { service, workspace } = await createService()
    const path = join(workspace, 'duplicate.txt')
    await writeFile(path, 'same\nsame\n')

    const ambiguous = await service.execute('edit_file', {
      path: 'duplicate.txt',
      edits: [{ oldText: 'same', newText: 'changed' }],
    })
    expect(ambiguous).toMatchObject({ isError: true })
    expect(ambiguous.content[0]).toMatchObject({ text: expect.stringContaining('must be unique') })
    expect(await readFile(path, 'utf8')).toBe('same\nsame\n')

    const missing = await service.execute('edit_file', {
      path: 'duplicate.txt',
      edits: [{ oldText: 'missing', newText: 'changed' }],
    })
    expect(missing).toMatchObject({ isError: true })
    expect(await readFile(path, 'utf8')).toBe('same\nsame\n')
  })

  it('lists entries relative to the requested directory with a bounded count', async () => {
    const { service, workspace } = await createService()
    await mkdir(join(workspace, 'docs', 'nested'), { recursive: true })
    await writeFile(join(workspace, 'docs', 'notes.txt'), 'notes\n')
    await writeFile(join(workspace, 'docs', 'readme.txt'), 'readme\n')

    const result = await service.execute('list_dir', {
      path: 'docs',
      depth: 1,
      maxEntries: 2,
    })

    expect(result.content).toEqual([{ type: 'text', text: 'nested/\nnotes.txt\n\n[2 entries limit reached]' }])
    expect(result.details).toMatchObject({ entries: 2, truncated: true })
  })
})
