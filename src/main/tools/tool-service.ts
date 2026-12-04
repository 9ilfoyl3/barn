import { isUtf8 } from 'node:buffer'
import { realpathSync } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import type { AccessMode } from '../../shared/models'
import type { ToolExecutionResult } from '../../shared/agent-protocol'
import type { RouterToolDescriptor } from '../../shared/router-tools'
import type { ShellService } from '../sandbox/shell-service'
import type { BrowserToolService } from '../browser/browser-tools'
import { resolveSandboxPolicy } from '../sandbox/policy'
import {
  findFilesInput,
  findWorkspaceFiles,
  listDirInput,
  listWorkspaceDirectory,
  searchFilesInput,
  searchWorkspaceContents,
} from './workspace-search'
import { isDeniedPath } from './workspace-path-policy'
import type { MemoryService } from '../memory/memory-service'
import type { MemoryUpdateInput } from '../../shared/models'
import type { ConnectorService } from '../connectors/connector-service'
import type { ConnectorSourceService } from '../sources/connector-source-service'
import type { SkillService } from '../skills/skill-service'
import type { SessionStore } from '../session/session-store'
import type { PermissionService } from '../permissions/permission-service'
import type { SearchBackend } from '../search/ripgrep'
import { extractDocumentText, MAX_DOCUMENT_TEXT_CHARS } from '../documents/document-text'
import { renderPdfPages } from '../documents/document-pages'
import { OfficeError } from '../office/office-errors'
import { fileArtifactDetails } from '../artifacts/file-artifacts'
import { diffTextLines, type WorkspaceDiffLine } from '../../shared/line-diff'
import { readUndoSnapshot, type WorkspaceUndoStore } from './workspace-undo-store'
import { assertOfficeFormat, type OfficeCliService, type OfficeFormat, type OfficeOperation } from '../office/officecli-service'
import type { OfficeRenderer } from '../office/office-renderer'
import {
  memoryForgetInput,
  memorySaveInput,
  memorySearchInput,
  memoryUpdateInput,
} from '../memory/memory-tool-inputs'
import {
  editFileInput,
  editWorkspaceFile,
  writeFileInput,
  writeWorkspaceFile,
} from './workspace-editing'

const readFileInput = z.object({
  path: z.string().min(1),
  startLine: z.number().int().positive().optional(),
  lineCount: z.number().int().positive().max(5_000).optional(),
})

const viewImageInput = z.object({
  path: z.string().min(1),
})

const viewImagesInput = z.object({
  paths: z.array(z.string().min(1).max(4_000)).min(1).max(6),
})

const readDocumentTextInput = z.object({
  path: z.string().min(1).max(4_000),
  maxChars: z.number().int().min(1).max(500_000).optional(),
})

const viewDocumentPagesInput = z.object({
  path: z.string().min(1).max(4_000),
  pages: z.array(z.number().int().positive()).max(12).optional(),
  maxPages: z.number().int().min(1).max(8).optional(),
  maxDimension: z.number().int().min(256).max(4_096).optional(),
})

const officeFormatSchema = z.enum(['docx', 'pptx', 'xlsx'])

const officeInspectInput = z.object({
  path: z.string().min(1).max(4_000),
  mode: z.enum(['text', 'annotated', 'outline', 'stats', 'issues']).default('outline'),
  start: z.number().int().positive().optional(),
  end: z.number().int().positive().optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).strict()

const officeCreateInput = z.object({
  format: officeFormatSchema,
  path: z.string().min(1).max(4_000).optional(),
  name: z.string().trim().min(1).max(180).optional(),
  templatePath: z.string().min(1).max(4_000).optional(),
}).strict()

const officeApplyInput = z.object({
  path: z.string().min(1).max(4_000),
  targetPath: z.string().min(1).max(4_000).optional(),
  operations: z.array(z.object({
    command: z.enum(['add', 'set', 'remove', 'move', 'swap']),
    path: z.string().min(1).optional(),
    parent: z.string().min(1).optional(),
    type: z.string().min(1).optional(),
    props: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
    to: z.string().min(1).optional(),
    from: z.string().min(1).optional(),
    selector: z.string().min(1).optional(),
    path2: z.string().min(1).optional(),
    index: z.number().int().optional(),
    after: z.string().min(1).optional(),
    before: z.string().min(1).optional(),
  }).strict()).min(1).max(500),
}).strict()

const officeRenderInput = z.object({
  path: z.string().min(1).max(4_000),
  pages: z.array(z.number().int().positive()).max(12).optional(),
  maxPages: z.number().int().min(1).max(8).optional(),
  maxWidth: z.number().int().min(256).max(4_096).optional(),
}).strict()

const sessionHistoryInput = z.object({
  startSeq: z.number().int().positive().optional(),
  endSeq: z.number().int().positive().optional(),
  query: z.string().trim().min(1).max(500).optional(),
  role: z.enum(['user', 'assistant', 'toolResult', 'system']).optional(),
  limit: z.number().int().min(1).max(50).default(20),
}).strict()

const connectorListInput = z.object({}).strict()
const semanticTriggerInput = z.object({
  query: z.string().trim().min(1).max(2_000),
  minConfidence: z.number().min(0).max(1).default(0.65),
}).strict()
const watchCreateInput = z.object({
  provider: z.enum(['github', 'dingtalk']),
  connectorId: z.string().uuid().optional(),
  target: z.string().trim().max(500).default(''),
  actors: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
  keywords: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
  mentionMe: z.boolean().default(false),
  semantic: semanticTriggerInput.optional(),
  purpose: z.enum(['analysis', 'reply']).default('analysis'),
  instruction: z.string().trim().min(1).max(20_000),
}).strict()
const watchListInput = z.object({}).strict()
const watchCancelInput = z.object({ query: z.string().trim().min(1).max(500) }).strict()
const skillListInput = z.object({
  query: z.string().trim().max(200).optional(),
  limit: z.number().int().min(1).max(200).default(100),
}).strict()
const skillReadInput = z.object({ id: z.string().trim().min(1).max(160) }).strict()
const skillFileInput = z.object({
  id: z.string().trim().min(1).max(160),
  path: z.string().trim().min(1).max(1_000),
}).strict()

const connectorCallInput = z.object({
  connectorId: z.string().uuid(),
  capability: z.string().trim().min(1).max(160),
  arguments: z.record(z.string(), z.unknown()).default({}),
}).strict()

const shellInput = z.object({
  command: z.string().min(1).max(20_000),
  cwd: z.string().default('.'),
  timeoutMs: z.number().int().positive().max(300_000).optional(),
})

const TOOL_INPUTS = {
  read_file: readFileInput,
  write_file: writeFileInput,
  edit_file: editFileInput,
  list_dir: listDirInput,
  search_files: searchFilesInput,
  find_files: findFilesInput,
  view_image: viewImageInput,
  view_images: viewImagesInput,
  read_document_text: readDocumentTextInput,
  view_document_pages: viewDocumentPagesInput,
  office_inspect: officeInspectInput,
  office_create: officeCreateInput,
  office_apply: officeApplyInput,
  office_render: officeRenderInput,
  shell: shellInput,
  memory_search: memorySearchInput,
  memory_save: memorySaveInput,
  memory_update: memoryUpdateInput,
  memory_forget: memoryForgetInput,
  connector_list: connectorListInput,
  connector_call: connectorCallInput,
  watch_create: watchCreateInput,
  watch_list: watchListInput,
  watch_cancel: watchCancelInput,
  skill_list: skillListInput,
  skill_read: skillReadInput,
  skill_file: skillFileInput,
  session_history: sessionHistoryInput,
} as const

const ROUTER_DIRECT_TOOLS = [
  'read_file',
  'write_file',
  'edit_file',
  'list_dir',
  'search_files',
  'find_files',
  'view_image',
  'view_images',
  'read_document_text',
  'view_document_pages',
  'office_inspect',
  'office_create',
  'office_apply',
  'office_render',
  'memory_search',
  'memory_save',
  'memory_update',
  'memory_forget',
  'connector_list',
  'connector_call',
  'watch_create',
  'watch_list',
  'watch_cancel',
  'skill_list',
  'skill_read',
  'skill_file',
] as const satisfies readonly (keyof typeof TOOL_INPUTS)[]

const ROUTER_TOOL_DESCRIPTIONS: Record<(typeof ROUTER_DIRECT_TOOLS)[number], string> = {
  read_file: 'Read a UTF-8 text file inside the authorized file scope, optionally by line range.',
  write_file: 'Create or completely overwrite a UTF-8 text file inside the authorized file scope.',
  edit_file: 'Apply exact text replacements to an existing UTF-8 file in the authorized scope. Read it first.',
  list_dir: 'List files and folders in the authorized file scope with bounded depth and entries.',
  search_files: 'Search UTF-8 file contents in the authorized scope by literal string or regular expression.',
  find_files: 'Find files by glob pattern in the authorized scope, respecting ignores and sensitive paths.',
  view_image: 'Attach a local PNG, JPEG, WebP, or GIF image from the authorized file scope.',
  view_images: 'Attach up to six local images from the authorized file scope for multimodal inspection.',
  read_document_text: 'Extract text from a PDF, DOCX, PPTX, XLSX, or text file in the authorized file scope. Image-only PDFs return no text.',
  view_document_pages: 'Render selected PDF pages as images for a multimodal model. Use for scanned or image-only documents; this is not OCR.',
  office_inspect: 'Inspect a DOCX, PPTX, or XLSX file using OfficeCLI. Use before editing and after editing to check structure or issues.',
  office_create: 'Create a DOCX, PPTX, or XLSX file through the structured Office engine. Honor an explicit user path.',
  office_apply: 'Edit an existing DOCX, PPTX, or XLSX file through structured OfficeCLI operations. Omit targetPath to edit the original in place.',
  office_render: 'Render selected DOCX, PPTX, or XLSX pages as images for multimodal visual verification.',
  memory_search: 'Search durable cross-session memory for relevant preferences, facts, decisions, or procedures.',
  memory_save: 'Save a stable reusable preference, fact, procedure, or decision. Never save credentials.',
  memory_update: 'Correct one existing memory by id and expected version. Read memory_search results first.',
  memory_forget: 'Archive one durable memory entry by id.',
  connector_list: 'List configured connectors, their status, and every capability input schema. Call this before using a connector.',
  connector_call: 'Invoke one connector capability with arguments matching its declared inputSchema. Reads return immediately; approval-backed writes queue an Action.',
  watch_create: 'Create a durable background watch for a connected GitHub repository/user set or DingTalk conversation. Supports actor, keyword, mention-me, and model-evaluated semantic triggers. Use the user’s instruction and reply purpose exactly; do not configure sources yourself.',
  watch_list: 'List active connector watches so the user can see or manage what Barn is monitoring.',
  watch_cancel: 'Stop one active connector watch by id, name, or DingTalk target name.',
  skill_list: 'List enabled user-installed skills and their summaries.',
  skill_read: 'Read the full instructions for one enabled skill.',
  skill_file: 'Read one supporting resource from an enabled skill folder.',
}

export interface ToolServiceOptions {
  workspaceRoot: string
  outputRoot: string
  privateTempRoot: string
  accessRoots?: readonly string[]
  getAccessMode?: () => AccessMode
  getPermissions?: () => Pick<PermissionService, 'request' | 'waitForDecision'> | undefined
  search?: SearchBackend
  shell: ShellService
  office?: {
    cli: OfficeCliService
    renderer: OfficeRenderer
  }
  memory?: MemoryService
  browser?: BrowserToolService
  connectors?: ConnectorService
  watches?: () => ConnectorSourceService | undefined
  skills?: SkillService
  sessions?: Pick<SessionStore, 'read'>
  workspaceUndo?: WorkspaceUndoStore
}

export interface ToolExecutor {
  execute(
    toolName: string,
    rawArgs: unknown,
    context?: ToolExecutionContext,
  ): Promise<ToolExecutionResult>
}

export interface ToolExecutionContext {
  workingDirectory?: string | undefined
  sessionId?: string | undefined
  taskId?: string | undefined
  signal?: AbortSignal | undefined
}

export class ToolService {
  private readonly defaultRoots: string[]
  private readonly accessRoots: string[]

  constructor(private readonly options: ToolServiceOptions) {
    this.defaultRoots = [options.workspaceRoot, options.outputRoot, options.privateTempRoot]
      .map((root) => realpathSync.native(root))
    this.accessRoots = uniqueCanonicalDirectories(options.accessRoots ?? [])
  }

  /** Stable disclosure for the Router's single `call` envelope. */
  listRouterTools(): RouterToolDescriptor[] {
    return ROUTER_DIRECT_TOOLS.flatMap((name) => {
      if (name.startsWith('memory_') && this.options.memory === undefined) return []
      if (name.startsWith('connector_') && this.options.connectors === undefined) return []
      if (name.startsWith('watch_') && this.options.watches?.() === undefined) return []
      if (name.startsWith('skill_') && this.options.skills === undefined) return []
      return [{
        name,
        description: ROUTER_TOOL_DESCRIPTIONS[name],
        inputSchema: jsonObjectSchema(TOOL_INPUTS[name]),
      }]
    })
  }

  async execute(
    toolName: string,
    rawArgs: unknown,
    context: ToolExecutionContext = {},
  ): Promise<ToolExecutionResult> {
    if (toolName.startsWith('browser_')) {
      const browser = this.options.browser
      if (browser === undefined) return errorResult('Browser tools are unavailable')
      return browser.execute(toolName, rawArgs, {
        workingDirectory: context.workingDirectory,
        sessionId: context.sessionId,
        ...(context.taskId === undefined ? {} : { taskId: context.taskId }),
      }, context.signal)
    }

    if (toolName === 'session_history') {
      const sessions = this.options.sessions
      if (sessions === undefined || context.sessionId === undefined) {
        return errorResult('Session history is unavailable for this run')
      }
      try {
        const args = sessionHistoryInput.parse(rawArgs)
        if (args.startSeq !== undefined && args.endSeq !== undefined && args.startSeq > args.endSeq) {
          return errorResult('startSeq must be less than or equal to endSeq')
        }
        const query = args.query?.toLocaleLowerCase()
        const messages = sessions.read(context.sessionId)
          .filter((event) => event.type === 'agent.message')
          .flatMap((event) => {
            const message = sessionEventMessage(event.data)
            if (message === undefined) return []
            if (args.role !== undefined && message.role !== args.role) return []
            if (args.startSeq !== undefined && event.seq < args.startSeq) return []
            if (args.endSeq !== undefined && event.seq > args.endSeq) return []
            if (query !== undefined && !message.text.toLocaleLowerCase().includes(query)) return []
            return [{ seq: event.seq, eventId: event.eventId, role: message.role, text: message.text }]
          })
        const selected: typeof messages = []
        let chars = 0
        for (const message of messages) {
          if (selected.length >= args.limit) break
          const text = truncateHistoryText(message.text, 6_000)
          if (chars + text.length > 40_000 && selected.length > 0) break
          selected.push({ ...message, text })
          chars += text.length
        }
        const lastSeq = selected.at(-1)?.seq
        const hasMore = lastSeq !== undefined && messages.some((message) => message.seq > lastSeq)
        const payload = {
          sessionId: context.sessionId,
          messages: selected,
          matched: messages.length,
          returned: selected.length,
          ...(hasMore && lastSeq !== undefined ? { nextStartSeq: lastSeq + 1 } : {}),
        }
        return {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
          details: { matched: messages.length, returned: selected.length, truncated: hasMore || selected.some((message) => message.text.length >= 6_000) },
        }
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : String(error))
      }
    }

    if (toolName === 'connector_list') {
      const connectors = this.options.connectors
      if (connectors === undefined) return errorResult('Connector tools are unavailable')
      try {
        const [definitions, instances] = await Promise.all([
          Promise.resolve(connectors.listDefinitions()),
          connectors.list(),
        ])
        return { content: [{ type: 'text', text: JSON.stringify({ definitions, instances }) }], details: { connectors: instances.length } }
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : String(error))
      }
    }

    if (toolName === 'watch_create' || toolName === 'watch_list' || toolName === 'watch_cancel') {
      const watches = this.options.watches?.()
      if (watches === undefined) return errorResult('Connector watches are unavailable')
      try {
        if (toolName === 'watch_create') {
          const args = watchCreateInput.parse(rawArgs)
          const source = await watches.createWatch({
            provider: args.provider,
            ...(args.connectorId === undefined ? {} : { connectorId: args.connectorId }),
            target: args.target,
            actors: args.actors,
            keywords: args.keywords,
            mentionMe: args.mentionMe,
            ...(args.semantic === undefined ? {} : { semantic: args.semantic }),
            purpose: args.purpose,
            instruction: args.instruction,
          })
          return {
            content: [{ type: 'text', text: JSON.stringify({ created: watchView(source) }) }],
            details: { sourceId: source.id, provider: source.config.kind, purpose: source.config.purpose ?? 'analysis' },
          }
        }
        if (toolName === 'watch_list') {
          const active = watches.listWatches().map(watchView)
          return {
            content: [{ type: 'text', text: JSON.stringify({ watches: active }) }],
            details: { watches: active.length },
          }
        }
        const args = watchCancelInput.parse(rawArgs)
        const removed = watches.cancelWatch(args.query)
        return {
          content: [{ type: 'text', text: JSON.stringify({ cancelled: watchView(removed) }) }],
          details: { sourceId: removed.id },
        }
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : String(error))
      }
    }

    if (toolName === 'connector_call') {
      const connectors = this.options.connectors
      if (connectors === undefined) return errorResult('Connector tools are unavailable')
      try {
        const args = connectorCallInput.parse(rawArgs)
        const result = await connectors.call(args, {
          ...(context.sessionId === undefined ? {} : { sessionId: context.sessionId }),
          ...(context.taskId === undefined ? {} : { taskId: context.taskId }),
        })
        return { content: [{ type: 'text', text: JSON.stringify(result) }], details: { kind: result.kind } }
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : String(error))
      }
    }

    if (toolName === 'skill_list') {
      const skills = this.options.skills
      if (skills === undefined) return errorResult('Skill tools are unavailable')
      try {
        const args = skillListInput.parse(rawArgs)
        const query = args.query?.toLocaleLowerCase()
        const summaries = skills.list()
          .filter((skill) => skill.enabled)
          .filter((skill) => query === undefined || `${skill.name} ${skill.description} ${skill.providerLabel}`.toLocaleLowerCase().includes(query))
          .slice(0, args.limit)
        return {
          content: [{ type: 'text', text: JSON.stringify({ skills: summaries }) }],
          details: { skills: summaries.length },
        }
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : String(error))
      }
    }

    if (toolName === 'skill_read') {
      const skills = this.options.skills
      if (skills === undefined) return errorResult('Skill tools are unavailable')
      try {
        const args = skillReadInput.parse(rawArgs)
        const skill = await skills.get(args.id)
        if (!skill.enabled) return errorResult(`Skill is disabled: ${args.id}`)
        return {
          content: [{ type: 'text', text: JSON.stringify(skill) }],
          details: { skillId: skill.id, source: skill.source },
        }
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : String(error))
      }
    }

    if (toolName === 'skill_file') {
      const skills = this.options.skills
      if (skills === undefined) return errorResult('Skill tools are unavailable')
      try {
        const args = skillFileInput.parse(rawArgs)
        const skill = await skills.get(args.id)
        if (!skill.enabled) return errorResult(`Skill is disabled: ${args.id}`)
        const file = await skills.readFile(args.id, args.path)
        return {
          content: [{
            type: 'text',
            text: file.text ?? `Binary skill resource: ${file.path}\nSize: ${file.size} bytes\nMedia type: ${file.mediaType}`,
          }],
          details: { skillId: skill.id, path: file.path, size: file.size, binary: file.binary },
        }
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : String(error))
      }
    }

    const input = TOOL_INPUTS[toolName as keyof typeof TOOL_INPUTS]
    if (input === undefined) {
      return errorResult(`Unknown tool: ${toolName}`)
    }

    try {
      context.signal?.throwIfAborted()
      const args = input.parse(rawArgs)
      const workingRoot = context.workingDirectory === undefined
        ? this.defaultRoots[0] ?? this.options.workspaceRoot
        : await realpath(context.workingDirectory)
      const roots = [...new Set([workingRoot, ...this.defaultRoots, ...this.accessRoots])]
      switch (toolName) {
        case 'read_file':
          return await this.readFile(args as z.infer<typeof readFileInput>, roots, workingRoot)
        case 'write_file':
          return await this.writeFile(args as z.infer<typeof writeFileInput>, roots, workingRoot, context)
        case 'edit_file':
          return await this.editFile(args as z.infer<typeof editFileInput>, roots, workingRoot)
        case 'list_dir':
          return await this.listDirectory(args as z.infer<typeof listDirInput>, roots, workingRoot)
        case 'search_files':
          return await this.searchFiles(args as z.infer<typeof searchFilesInput>, roots, workingRoot, context.signal)
        case 'find_files':
          return await this.findFiles(args as z.infer<typeof findFilesInput>, roots, workingRoot, context.signal)
        case 'view_image':
          return await this.viewImage(args as z.infer<typeof viewImageInput>, roots, workingRoot)
        case 'view_images':
          return await this.viewImages(args as z.infer<typeof viewImagesInput>, roots, workingRoot)
        case 'read_document_text':
          return await this.readDocumentText(args as z.infer<typeof readDocumentTextInput>, roots, workingRoot)
        case 'view_document_pages':
          return await this.viewDocumentPages(args as z.infer<typeof viewDocumentPagesInput>, roots, workingRoot)
        case 'office_inspect':
          return await this.officeInspect(args as z.infer<typeof officeInspectInput>, roots, workingRoot, context.signal)
        case 'office_create':
          return await this.officeCreate(args as z.infer<typeof officeCreateInput>, roots, workingRoot, context)
        case 'office_apply':
          return await this.officeApply(args as z.infer<typeof officeApplyInput>, roots, workingRoot, context)
        case 'office_render':
          return await this.officeRender(args as z.infer<typeof officeRenderInput>, roots, workingRoot, context.signal)
        case 'shell':
          return await this.runShell(args as z.infer<typeof shellInput>, workingRoot, context)
        case 'memory_search':
          return this.memorySearch(args as z.infer<typeof memorySearchInput>, workingRoot, context.sessionId)
        case 'memory_save':
          return this.memorySave(args as z.infer<typeof memorySaveInput>, workingRoot)
        case 'memory_update':
          return this.memoryUpdate(args as z.infer<typeof memoryUpdateInput>)
        case 'memory_forget':
          return this.memoryForget(args as z.infer<typeof memoryForgetInput>)
        default:
          return errorResult(`Unknown tool: ${toolName}`)
      }
    } catch (error) {
      return errorResult(error instanceof Error ? error.message : String(error))
    }
  }

  private async readFile(
    input: z.infer<typeof readFileInput>,
    roots: string[],
    defaultRoot: string,
  ): Promise<ToolExecutionResult> {
    const path = await this.safeExistingPath(input.path, roots, defaultRoot)
    const info = await stat(path)
    if (!info.isFile()) throw new Error(`Not a file: ${input.path}`)
    if (info.size > 20 * 1024 * 1024) throw new Error('File is too large to read directly')

    const bytes = await readFile(path)
    if (!isUtf8(bytes)) {
      return {
        content: [{
          type: 'text',
          text: `Binary file: ${input.path}\nSize: ${info.size} bytes\nUse shell tools to extract text or view_image for supported image files.`,
        }],
        details: {
          path,
          size: info.size,
          binary: true,
        },
      }
    }

    const lines = bytes.toString('utf8').split(/\r?\n/)
    const startIndex = (input.startLine ?? 1) - 1
    const count = input.lineCount ?? 2_000
    const selected = lines.slice(startIndex, startIndex + count)
    const endLine = Math.min(startIndex + selected.length, lines.length)
    return {
      content: [{
        type: 'text',
        text: selected.map((line, index) => `${startIndex + index + 1}: ${line}`).join('\n'),
      }],
      details: {
        path,
        size: info.size,
        startLine: startIndex + 1,
        endLine,
        totalLines: lines.length,
        truncated: endLine < lines.length,
      },
    }
  }

  private async writeFile(
    input: z.infer<typeof writeFileInput>,
    roots: string[],
    defaultRoot: string,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    const path = await this.safeWritablePath(input.path, roots, defaultRoot)
    const existing = await stat(path).then(() => true).catch((error: unknown) => {
      if (isMissingPath(error)) return false
      throw error
    })
    if (existing) {
      await this.requireRecommendedApproval({
        kind: 'destructive',
        title: 'Approve file overwrite',
        summary: `Overwrite ${path}?`,
        details: `Barn will replace the existing file at ${path}.`,
        ...(context.taskId === undefined ? {} : { taskId: context.taskId }),
      }, context.signal)
    }
    const snapshot = existing ? await readUndoSnapshot(path) : { path, mode: 0o600 }
    const changeId = this.options.workspaceUndo?.record(snapshot)
    const before = snapshot.before !== undefined && isUtf8(snapshot.before) ? snapshot.before.toString('utf8') : ''
    const result = await writeWorkspaceFile(path, input.content)
    if (changeId !== undefined) this.options.workspaceUndo?.markApplied(changeId, Buffer.from(input.content, 'utf8'))
    const diff = diffTextLines(before, input.content)
    return {
      ...result,
      details: {
        ...(typeof result.details === 'object' && result.details !== null ? result.details : {}),
        artifact: fileArtifactDetails(path, existing ? 'updated' : 'created'),
        changes: [{
          path,
          displayPath: displayPathFor(path, defaultRoot),
          additions: diff.additions,
          deletions: diff.deletions,
          lines: diff.lines,
          ...(changeId === undefined ? {} : { changeId }),
        }],
      },
    }
  }

  private async editFile(
    input: z.infer<typeof editFileInput>,
    roots: string[],
    defaultRoot: string,
  ): Promise<ToolExecutionResult> {
    const path = await this.safeExistingPath(input.path, roots, defaultRoot)
    const snapshot = await readUndoSnapshot(path)
    const changeId = this.options.workspaceUndo?.record(snapshot)
    const result = await editWorkspaceFile(path, input.edits)
    if (changeId !== undefined) this.options.workspaceUndo?.markApplied(changeId, await readFile(path))
    const lines: WorkspaceDiffLine[] = []
    let additions = 0
    let deletions = 0
    for (const [index, edit] of input.edits.entries()) {
      if (index > 0) lines.push({ text: '⋯', tone: 'context' })
      const diff = diffTextLines(edit.oldText, edit.newText)
      additions += diff.additions
      deletions += diff.deletions
      lines.push(...diff.lines)
    }
    return {
      ...result,
      details: {
        ...(typeof result.details === 'object' && result.details !== null ? result.details : {}),
        artifact: fileArtifactDetails(path, 'updated'),
        changes: [{
          path,
          displayPath: displayPathFor(path, defaultRoot),
          additions,
          deletions,
          lines,
          ...(changeId === undefined ? {} : { changeId }),
        }],
      },
    }
  }

  private async listDirectory(
    input: z.infer<typeof listDirInput>,
    roots: string[],
    defaultRoot: string,
  ): Promise<ToolExecutionResult> {
    const path = await this.safeExistingPath(input.path, roots, defaultRoot)
    if (!(await stat(path)).isDirectory()) throw new Error(`Not a directory: ${input.path}`)
    return listWorkspaceDirectory(path, input)
  }

  private async searchFiles(
    input: z.infer<typeof searchFilesInput>,
    roots: string[],
    defaultRoot: string,
    signal?: AbortSignal,
  ): Promise<ToolExecutionResult> {
    const path = await this.safeExistingPath(input.path, roots, defaultRoot)
    const backend = this.options.search
    if (backend?.isAvailable() === true) {
      const result = await backend.searchFiles(path, input, signal)
      if (result !== undefined) return result
    }
    return searchWorkspaceContents(path, input)
  }

  private async findFiles(
    input: z.infer<typeof findFilesInput>,
    roots: string[],
    defaultRoot: string,
    signal?: AbortSignal,
  ): Promise<ToolExecutionResult> {
    const path = await this.safeExistingPath(input.path, roots, defaultRoot)
    const backend = this.options.search
    if (backend?.isAvailable() === true) {
      const result = await backend.findFiles(path, input, signal)
      if (result !== undefined) return result
    }
    return findWorkspaceFiles(path, input)
  }

  private async viewImage(
    input: z.infer<typeof viewImageInput>,
    roots: string[],
    defaultRoot: string,
  ): Promise<ToolExecutionResult> {
    const path = await this.safeExistingPath(input.path, roots, defaultRoot)
    const mimeType = imageMimeType(path)
    if (mimeType === undefined) throw new Error(`Unsupported image type: ${extname(path) || '(none)'}`)
    const info = await stat(path)
    if (info.size > 20 * 1024 * 1024) throw new Error('Image is too large to attach')
    const bytes = await readFile(path)
    return {
      content: [{
        type: 'image',
        data: bytes.toString('base64'),
        mimeType,
      }],
      details: { path, size: info.size, mimeType },
    }
  }

  private async viewImages(
    input: z.infer<typeof viewImagesInput>,
    roots: string[],
    defaultRoot: string,
  ): Promise<ToolExecutionResult> {
    const content: Array<{ type: 'image'; data: string; mimeType: string }> = []
    const paths: string[] = []
    let totalBytes = 0
    for (const requested of input.paths) {
      const path = await this.safeExistingPath(requested, roots, defaultRoot)
      const info = await stat(path)
      if (!info.isFile()) throw new Error(`Not a file: ${requested}`)
      if (info.size > 20 * 1024 * 1024) throw new Error(`Image is too large to attach: ${requested}`)
      const mimeType = imageMimeType(path)
      if (mimeType === undefined) throw new Error(`Unsupported image type: ${extname(path) || '(none)'}`)
      totalBytes += info.size
      if (totalBytes > 50 * 1024 * 1024) throw new Error('Images exceed the 50MB total attachment limit')
      content.push({
        type: 'image',
        data: (await readFile(path)).toString('base64'),
        mimeType,
      })
      paths.push(path)
    }
    return {
      content,
      details: { paths, count: paths.length, totalBytes },
    }
  }

  private async readDocumentText(
    input: z.infer<typeof readDocumentTextInput>,
    roots: string[],
    defaultRoot: string,
  ): Promise<ToolExecutionResult> {
    const path = await this.safeExistingPath(input.path, roots, defaultRoot)
    const document = await extractDocumentText(path, input.maxChars ?? MAX_DOCUMENT_TEXT_CHARS)
    if (document.kind === 'unsupported') {
      return errorResult('Unsupported document format. Use view_document_pages for PDFs or view_images for images.')
    }
    const text = document.hasText
      ? document.text
      : 'No text layer found. Use view_document_pages to inspect this document visually.'
    return {
      content: [{ type: 'text', text }],
      details: {
        path,
        kind: document.kind,
        size: document.size,
        hasText: document.hasText,
        truncated: document.truncated,
        ...(document.pages === undefined ? {} : { pages: document.pages }),
        ...(document.hasText ? {} : { suggestVisual: true }),
      },
    }
  }

  private async viewDocumentPages(
    input: z.infer<typeof viewDocumentPagesInput>,
    roots: string[],
    defaultRoot: string,
  ): Promise<ToolExecutionResult> {
    const path = await this.safeExistingPath(input.path, roots, defaultRoot)
    const info = await stat(path)
    if (!info.isFile()) throw new Error(`Not a file: ${input.path}`)
    const mimeType = imageMimeType(path)
    if (mimeType !== undefined) {
      if (info.size > 20 * 1024 * 1024) throw new Error('Image is too large to attach')
      return {
        content: [{ type: 'image', data: (await readFile(path)).toString('base64'), mimeType }],
        details: { path, pages: [1], image: true },
      }
    }
    if (extname(path).toLowerCase() !== '.pdf') {
      return errorResult('view_document_pages supports PDF and image files. Use read_document_text for text documents.')
    }
    const rendered = await renderPdfPages(path, {
      ...(input.pages === undefined ? {} : { pages: input.pages }),
      ...(input.maxPages === undefined ? {} : { maxPages: input.maxPages }),
      ...(input.maxDimension === undefined ? {} : { maxDimension: input.maxDimension }),
    })
    return {
      content: rendered.pages.map((page) => ({
        type: 'image' as const,
        data: Buffer.from(page.data).toString('base64'),
        mimeType: page.mimeType,
      })),
      details: {
        path,
        pages: rendered.pages.map((page) => page.page),
        totalPages: rendered.totalPages,
        truncated: rendered.truncated,
      },
    }
  }

  private async officeInspect(
    input: z.infer<typeof officeInspectInput>,
    roots: string[],
    defaultRoot: string,
    signal?: AbortSignal,
  ): Promise<ToolExecutionResult> {
    const office = this.requireOffice()
    const path = await this.safeExistingPath(input.path, roots, defaultRoot)
    await this.assertOfficeFile(path)
    const result = await office.cli.inspect(path, input.mode, {
      ...(input.start === undefined ? {} : { start: input.start }),
      ...(input.end === undefined ? {} : { end: input.end }),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
    }, signal)
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      details: { path, mode: input.mode, success: result.success },
    }
  }

  private async officeCreate(
    input: z.infer<typeof officeCreateInput>,
    roots: string[],
    defaultRoot: string,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    const office = this.requireOffice()
    const targetPath = input.path === undefined
      ? await this.defaultOfficePath(input.format, input.name, roots, defaultRoot, context.taskId)
      : await this.safeWritablePath(input.path, roots, defaultRoot)
    assertOfficeFormat(targetPath)
    const templatePath = input.templatePath === undefined
      ? undefined
      : await this.safeExistingPath(input.templatePath, roots, defaultRoot)
    if (templatePath !== undefined) await this.assertOfficeFile(templatePath)

    if (await pathExists(targetPath)) {
      await this.requireRecommendedApproval({
        kind: 'destructive',
        title: 'Approve Office file overwrite',
        summary: `Overwrite ${targetPath}?`,
        details: `Barn will replace the existing file at ${targetPath}.`,
        ...(context.taskId === undefined ? {} : { taskId: context.taskId }),
      }, context.signal)
    }

    const result = await office.cli.create({
      format: input.format,
      targetPath,
      overwrite: true,
      ...(templatePath === undefined ? {} : { templatePath }),
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    })
    return officeMutationResult(result)
  }

  private async officeApply(
    input: z.infer<typeof officeApplyInput>,
    roots: string[],
    defaultRoot: string,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    const office = this.requireOffice()
    const sourcePath = await this.safeExistingPath(input.path, roots, defaultRoot)
    await this.assertOfficeFile(sourcePath)
    const targetPath = input.targetPath === undefined
      ? sourcePath
      : await this.safeWritablePath(input.targetPath, roots, defaultRoot)
    assertOfficeFormat(targetPath)

    if (targetPath !== sourcePath) {
      await this.requireRecommendedApproval({
        kind: 'external-write',
        title: 'Approve Office output',
        summary: `Create ${targetPath} from ${sourcePath}?`,
        details: `Barn will write the edited Office file to ${targetPath}.`,
        ...(context.taskId === undefined ? {} : { taskId: context.taskId }),
      }, context.signal)
    }

    const result = await office.cli.apply({
      sourcePath,
      targetPath,
      operations: input.operations as OfficeOperation[],
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    })
    return officeMutationResult(result)
  }

  private async officeRender(
    input: z.infer<typeof officeRenderInput>,
    roots: string[],
    defaultRoot: string,
    signal?: AbortSignal,
  ): Promise<ToolExecutionResult> {
    const office = this.requireOffice()
    const path = await this.safeExistingPath(input.path, roots, defaultRoot)
    await this.assertOfficeFile(path)
    const rendered = await office.renderer.renderPages(path, {
      ...(input.pages === undefined ? {} : { pages: input.pages }),
      ...(input.maxPages === undefined ? {} : { maxPages: input.maxPages }),
      ...(input.maxWidth === undefined ? {} : { maxWidth: input.maxWidth }),
    }, signal)
    return {
      content: [
        { type: 'text', text: JSON.stringify({ path, pages: rendered.pages.map((page) => page.page) }) },
        ...rendered.pages.map((page) => ({
          type: 'image' as const,
          data: page.data.toString('base64'),
          mimeType: 'image/png',
        })),
      ],
      details: {
        path,
        pages: rendered.pages.map((page) => page.page),
        totalPages: rendered.totalPages,
        sizes: rendered.pages.map((page) => ({ width: page.width, height: page.height })),
      },
    }
  }

  private requireOffice(): { cli: OfficeCliService; renderer: OfficeRenderer } {
    if (this.options.office === undefined) {
      throw new OfficeError('binary_missing', 'Office editing is unavailable in this build.')
    }
    return this.options.office
  }

  private async assertOfficeFile(path: string): Promise<void> {
    assertOfficeFormat(path)
    const info = await stat(path)
    if (!info.isFile()) throw new Error(`Not a file: ${path}`)
    if (info.size > 100 * 1024 * 1024) {
      throw new OfficeError('file_too_large', 'Office files must be 100 MB or smaller.')
    }
  }

  private async defaultOfficePath(
    format: OfficeFormat,
    requestedName: string | undefined,
    roots: string[],
    defaultRoot: string,
    taskId: string | undefined,
  ): Promise<string> {
    const directory = taskId === undefined
      ? defaultRoot
      : join(this.options.outputRoot, taskId)
    const rawName = requestedName ?? `barn-office-${new Date().toISOString().replaceAll(/[:.]/g, '-')}`
    const safeName = Array.from(rawName).map((character) => {
      const code = character.codePointAt(0) ?? 0
      return code < 32 || '<>:"/\\|?*'.includes(character) ? '_' : character
    }).join('').trim() || 'office-file'
    const withExtension = extname(safeName).toLowerCase() === `.${format}` ? safeName : `${safeName}.${format}`
    return this.safeWritablePath(join(directory, withExtension), roots, defaultRoot)
  }

  private memorySearch(
    input: z.infer<typeof memorySearchInput>,
    workingRoot: string,
    sessionId?: string,
  ): ToolExecutionResult {
    const memory = this.requireMemory()
    const entries = memory.search(input.query, workingRoot, input.limit, input.scope, sessionId)
    return {
      content: [{ type: 'text', text: entries.length === 0 ? 'No matching memory entries.' : JSON.stringify({ memories: entries }, null, 2) }],
      details: { count: entries.length, ids: entries.map((entry) => entry.id) },
    }
  }

  private memorySave(
    input: z.infer<typeof memorySaveInput>,
    workingRoot: string,
  ): ToolExecutionResult {
    const entry = this.requireMemory().save({
      kind: input.kind,
      scope: input.scope,
      title: input.title,
      content: input.content,
      tags: input.tags,
      pinned: input.pinned,
      sourceAuthority: 'inferred',
      status: 'candidate',
      ...(input.key === undefined ? {} : { key: input.key }),
      ...(input.expectedVersion === undefined ? {} : { expectedVersion: input.expectedVersion }),
      ...(input.scope === 'workspace' ? { workspacePath: workingRoot } : {}),
    })
    return {
      content: [{ type: 'text', text: `Saved memory: ${entry.title}` }],
      details: { id: entry.id, version: entry.version },
    }
  }

  private memoryForget(input: z.infer<typeof memoryForgetInput>): ToolExecutionResult {
    const memory = this.requireMemory()
    if (!memory.getSettings().enabled) throw new Error('Agent memory is disabled')
    memory.forget(input.id)
    return {
      content: [{ type: 'text', text: `Forgot memory ${input.id}` }],
      details: { id: input.id },
    }
  }

  private memoryUpdate(input: z.infer<typeof memoryUpdateInput>): ToolExecutionResult {
    const change: MemoryUpdateInput = {
      id: input.id,
      expectedVersion: input.expectedVersion,
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.content === undefined ? {} : { content: input.content }),
      ...(input.tags === undefined ? {} : { tags: input.tags }),
      ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
      ...(input.confidence === undefined ? {} : { confidence: input.confidence }),
      ...(input.validUntil === undefined ? {} : { validUntil: input.validUntil }),
    }
    const entry = this.requireMemory().update(change)
    return {
      content: [{ type: 'text', text: `Updated memory: ${entry.title}` }],
      details: { id: entry.id, version: entry.version },
    }
  }

  private requireMemory(): MemoryService {
    if (this.options.memory === undefined) throw new Error('Agent memory is not available')
    return this.options.memory
  }

  private async runShell(
    input: z.infer<typeof shellInput>,
    workingRoot: string,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    context.signal?.throwIfAborted()
    const cwd = await this.safeExistingPath(input.cwd, [workingRoot, ...this.defaultRoots, ...this.accessRoots], workingRoot)
    if (!(await stat(cwd)).isDirectory()) throw new Error(`Not a directory: ${input.cwd}`)
    const accessMode = this.options.getAccessMode?.() ?? 'recommended'
    const fileChanging = isFileChangingShellCommand(input.command)
    const approvalRequired = await isDestructiveShellCommand(input.command, cwd)
    if (OFFICE_CONVERSION_COMMAND.test(input.command)) {
      throw new Error('Use the structured office_* tools for DOCX, PPTX, or XLSX work instead of LibreOffice or soffice.')
    }
    if (approvalRequired) {
      await this.requireRecommendedApproval({
        kind: 'destructive',
        title: 'Approve file-changing command',
        summary: `Run a command that may change files: ${truncateForApproval(input.command)}`,
        details: input.command,
        ...(context.taskId === undefined ? {} : { taskId: context.taskId }),
      }, context.signal)
    }
    const policy = resolveSandboxPolicy({
      mode: 'workspace-write',
      workspaceRoot: workingRoot,
      outputRoot: this.options.outputRoot,
      privateTempRoot: this.options.privateTempRoot,
      additionalReadRoots: this.accessRoots,
      additionalWriteRoots: accessMode === 'full' || fileChanging ? this.accessRoots : [],
      ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
    })
    const result = await this.options.shell.run({
      command: input.command,
      cwd,
      policy,
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    })
    const text = [
      `Exit code: ${result.exitCode ?? 'unknown'}`,
      result.stdout.length > 0 ? `\nSTDOUT\n${result.stdout}` : '',
      result.stderr.length > 0 ? `\nSTDERR\n${result.stderr}` : '',
      result.timedOut ? '\nTimed out.' : '',
      result.aborted ? '\nAborted.' : '',
    ].join('')
    return {
      content: [{ type: 'text', text }],
      details: {
        command: result.command,
        cwd: result.cwd,
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        aborted: result.aborted,
        sandbox: result.sandbox,
      },
      ...(result.exitCode === 0 ? {} : { isError: true }),
    }
  }

  private async safeExistingPath(input: string, roots: string[], defaultRoot: string): Promise<string> {
    const expanded = expandUserPath(input)
    const candidate = isAbsolute(expanded) ? expanded : resolve(defaultRoot, expanded)
    const canonical = await realpath(candidate)
    this.assertAllowed(canonical, roots)
    return canonical
  }

  private async safeWritablePath(input: string, roots: string[], defaultRoot: string): Promise<string> {
    const expanded = expandUserPath(input)
    const candidate = isAbsolute(expanded) ? resolve(expanded) : resolve(defaultRoot, expanded)
    const ancestor = await this.nearestExistingAncestor(candidate)
    const canonicalAncestor = await realpath(ancestor)
    const canonical = resolve(canonicalAncestor, relative(ancestor, candidate))
    this.assertAllowed(canonical, roots)
    return canonical
  }

  private async nearestExistingAncestor(path: string): Promise<string> {
    let current = path
    while (true) {
      try {
        await stat(current)
        return current
      } catch (error) {
        if (!isMissingPath(error)) throw error
        const parent = dirname(current)
        if (parent === current) throw error
        current = parent
      }
    }
  }

  private async requireRecommendedApproval(
    input: {
      kind: 'external-write' | 'destructive'
      title: string
      summary: string
      details?: string
      taskId?: string
    },
    signal?: AbortSignal,
  ): Promise<void> {
    if ((this.options.getAccessMode?.() ?? 'recommended') === 'full') return
    signal?.throwIfAborted()
    const permissions = this.options.getPermissions?.()
    if (permissions === undefined) throw new Error('Approvals are unavailable for this action')
    const outcome = permissions.request(input)
    if (outcome.decision === 'denied') throw new Error(outcome.reason)
    if (outcome.decision !== 'approval_required') return
    const decision = await permissions.waitForDecision(outcome.approval.id, signal)
    if (decision === 'denied') throw new Error('The action was denied.')
  }

  private assertAllowed(path: string, roots: string[]): void {
    if (isDeniedPath(path)) throw new Error('Access to this path is denied')
    const allowed = roots.some((root) => {
      const rel = relative(root, path)
      return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
    })
    if (!allowed) throw new Error('Path is outside the authorized file scope')
  }
}

function officeMutationResult(result: {
  path: string
  action: 'created' | 'updated'
  format: OfficeFormat
  title: string
}): ToolExecutionResult {
  return {
    content: [{ type: 'text', text: result.action === 'updated' ? `Updated ${result.path}` : `Created ${result.path}` }],
    details: {
      artifact: {
        type: 'file',
        path: result.path,
        action: result.action,
        format: result.format,
        title: result.title,
      },
    },
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch (error) {
    if (isMissingPath(error)) return false
    throw error
  }
}

function expandUserPath(input: string): string {
  if (input === '~') return homedir()
  if (input.startsWith('~/') || input.startsWith('~\\')) return resolve(homedir(), input.slice(2))
  return input
}

function uniqueCanonicalDirectories(roots: readonly string[]): string[] {
  const resolved: string[] = []
  for (const root of roots) {
    try {
      const canonical = realpathSync.native(root)
      if (!resolved.includes(canonical)) resolved.push(canonical)
    } catch {
      // Access roots are best effort: a disconnected volume should not make every tool unavailable.
    }
  }
  return resolved
}

const DESTRUCTIVE_SHELL_COMMAND = /(?:^|[;&|()\s])(?:rm|rmdir|del|erase|format|diskpart|mkfs(?:\.\w+)?|dd|shred|truncate|mv|move|ren|rename|cp|copy|xcopy|robocopy|install|ln|chmod|chown|git\s+clean)(?:\s|$)/i
const OFFICE_CONVERSION_COMMAND = /(?:^|[;&|()\s])(?:soffice|libreoffice)(?:\.exe)?(?:\s|$)/i
const SHELL_WRITE_REDIRECT = /(^|[^>])>{1,2}(?![>&])/
const SHELL_COMMAND_CHAIN = /&&|\|\||[;|]/
const SIMPLE_SHELL_WORD = /^[^\s;&|<>`$()'"]+$/
const SIMPLE_NEW_PATH_COMMAND = /^\s*(mkdir|md|touch)\s+(?:-p\s+)?([^\s;&|<>`$()'"]+)\s*$/i
const SIMPLE_NEW_REDIRECT = /^\s*printf\s+('[^']*'|"[^"]*")\s*>{1,2}\s*([^\s;&|<>`$()'"]+)\s*$/i
const SIMPLE_CREATE_COMMAND = /^\s*(?:mkdir|md|touch)\b/i

async function isDestructiveShellCommand(
  command: string,
  cwd: string,
): Promise<boolean> {
  if (DESTRUCTIVE_SHELL_COMMAND.test(command) || OFFICE_CONVERSION_COMMAND.test(command) || SHELL_COMMAND_CHAIN.test(command)) return true
  const createMatch = SIMPLE_NEW_PATH_COMMAND.exec(command)
  if (createMatch?.[2] !== undefined) {
    const target = expandUserPath(createMatch[2])
    return !isPlainRelativePath(target) || await pathExists(resolve(cwd, target))
  }
  const redirectMatch = SIMPLE_NEW_REDIRECT.exec(command)
  if (redirectMatch?.[2] !== undefined) {
    const target = expandUserPath(redirectMatch[2])
    return !isPlainRelativePath(target) || await pathExists(resolve(cwd, target))
  }
  if (SIMPLE_CREATE_COMMAND.test(command)) return true
  return SHELL_WRITE_REDIRECT.test(command)
}

function isPlainRelativePath(value: string): boolean {
  return SIMPLE_SHELL_WORD.test(value) && !isAbsolute(value)
}

function isFileChangingShellCommand(command: string): boolean {
  return DESTRUCTIVE_SHELL_COMMAND.test(command)
    || OFFICE_CONVERSION_COMMAND.test(command)
    || SIMPLE_CREATE_COMMAND.test(command)
    || SHELL_WRITE_REDIRECT.test(command)
}

function truncateForApproval(value: string): string {
  const normalized = value.replace(/\s+/g, ' ').trim()
  return normalized.length <= 180 ? normalized : `${normalized.slice(0, 177)}...`
}

function jsonObjectSchema(schema: z.ZodType): Record<string, unknown> {
  const generated = z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>
  delete generated.$schema
  return generated
}

function imageMimeType(path: string): string | undefined {
  switch (extname(path).toLowerCase()) {
    case '.png': return 'image/png'
    case '.jpg':
    case '.jpeg': return 'image/jpeg'
    case '.webp': return 'image/webp'
    case '.gif': return 'image/gif'
    default: return undefined
  }
}

function displayPathFor(path: string, root: string): string {
  const relativePath = relative(root, path)
  return relativePath.length > 0 && !relativePath.startsWith('..') && !isAbsolute(relativePath)
    ? relativePath
    : path
}

function isMissingPath(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && error.code === 'ENOENT'
}

function sessionEventMessage(data: unknown): { role: 'user' | 'assistant' | 'toolResult' | 'system'; text: string } | undefined {
  if (!isRecord(data) || !isRecord(data.message)) return undefined
  const role = data.message.role
  if (role !== 'user' && role !== 'assistant' && role !== 'toolResult' && role !== 'system') return undefined
  const content = data.message.content
  const text = typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.flatMap((block): string[] => (
          isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? [block.text] : []
        )).join('\n')
      : ''
  if (text.trim().length === 0) return undefined
  return { role, text }
}

function truncateHistoryText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value
  const marker = `\n\n[message truncated; request a narrower session_history range for the rest]\n\n`
  const available = Math.max(0, maxChars - marker.length)
  const head = Math.ceil(available * 0.65)
  const tail = Math.max(0, available - head)
  return `${value.slice(0, head)}${marker}${tail === 0 ? '' : value.slice(-tail)}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function watchView(source: import('../../shared/models').ConnectorSource): Record<string, unknown> {
  const trigger = source.config.trigger
  return {
    id: source.id,
    name: source.name,
    provider: source.config.kind,
    enabled: source.enabled,
    purpose: source.config.purpose ?? 'analysis',
    instruction: source.config.instruction,
    ...(source.config.kind === 'github'
      ? {
          scope: source.config.scope ?? 'repository',
          repository: source.config.owner === undefined ? undefined : `${source.config.owner}/${source.config.repo}`,
          actors: trigger?.actors ?? source.config.actors ?? [],
          keywords: trigger?.keywords ?? [],
          mentionMe: trigger?.mentionMe ?? false,
          semantic: trigger?.semantic,
        }
      : {
          target: source.config.targetLabel ?? source.config.conversationId ?? source.config.userId,
          actors: trigger?.actors ?? [],
          keywords: trigger?.keywords ?? source.config.keywords,
          mentionMe: trigger?.mentionMe ?? false,
          semantic: trigger?.semantic,
        }),
    lastCheckedAt: source.lastCheckedAt,
    lastError: source.lastError,
  }
}

function errorResult(message: string): ToolExecutionResult {
  return {
    content: [{ type: 'text', text: message }],
    details: { error: message },
    isError: true,
  }
}
