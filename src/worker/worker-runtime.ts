import { randomUUID } from 'node:crypto'
import { Agent, type AgentMessage, type AgentTool } from '@earendil-works/pi-agent-core'
import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  type Message,
  type Model,
  type SimpleStreamOptions,
  type TranscriptContext,
} from '@earendil-works/pi-ai'
import { Type } from 'typebox'
import { composeWorkerSystemPrompt } from '../shared/agent-prompts'
import { ContextManager } from './context-manager'
import {
  parseHostToWorkerMessage,
  toolExecutionResultSchema,
  type HostToWorkerMessage,
  type ToolExecutionResult,
  type SessionUiEvent,
  type WorkerRequestInput,
  type WorkerSessionSeed,
  type WorkerToHostMessage,
} from '../shared/agent-protocol'

export interface WorkerPort {
  postMessage(message: WorkerToHostMessage): void
  onMessage(listener: (message: unknown) => void): () => void
}

interface PendingHostRequest {
  resolve(value: unknown): void
  reject(error: Error): void
  cleanup(): void
}

interface ActiveModelStream {
  stream: AssistantMessageEventStream
  model: Model<Api>
  partial?: AssistantMessage
}

export class WorkerRuntime {
  private sessionId: string | undefined
  private session: WorkerSession | undefined
  private readonly pendingHostRequests = new Map<string, PendingHostRequest>()
  private readonly modelStreams = new Map<string, ActiveModelStream>()
  private shutdown = false

  constructor(private readonly port: WorkerPort) {
    port.onMessage((message) => this.handleMessage(message))
  }

  start(): void {
    this.port.postMessage({ type: 'worker.ready' })
  }

  private handleMessage(value: unknown): void {
    if (this.shutdown) return
    let message: HostToWorkerMessage
    try {
      message = parseHostToWorkerMessage(value)
    } catch (error) {
      const requestId = requestIdFromUnknown(value)
      this.port.postMessage({
        type: 'request.error',
        requestId: requestId ?? 'invalid-host-message',
        error: error instanceof Error ? error.message : String(error),
      })
      return
    }

    switch (message.type) {
      case 'worker.initialize':
        this.respondOk(message.requestId)
        return
      case 'session.open':
        this.openSession(message.requestId, message.session)
        return
      case 'session.prompt':
        this.prompt(message.requestId, message.sessionId, message.text)
        return
      case 'session.cancel':
        this.cancel(message.requestId, message.sessionId)
        return
      case 'session.close':
        this.closeSession(message.requestId, message.sessionId)
        return
      case 'request.ok':
        this.resolveHostRequest(message.requestId, message.result)
        return
      case 'request.error':
        this.rejectHostRequest(message.requestId, message.error)
        return
      case 'model.event':
        this.pushModelEvent(message.requestId, message.event)
        return
      case 'model.error': {
        const active = this.modelStreams.get(message.requestId)
        if (active !== undefined) {
          this.modelStreams.delete(message.requestId)
          active.stream.push({
            type: 'error',
            reason: 'error',
            error: errorMessage(active.model, message.error),
          })
        }
        return
      }
      case 'shutdown':
        this.stop()
        return
    }
  }

  private openSession(requestId: string, seed: WorkerSessionSeed): void {
    try {
      if (this.session?.running === true) throw new Error('Session is already running')
      if (this.sessionId !== undefined && this.sessionId !== seed.sessionId) {
        throw new Error(`Worker runtime already hosts Session ${this.sessionId}`)
      }
      const session = new WorkerSession(
        seed,
        (toolName, args, signal) => this.executeTool(seed.sessionId, toolName, args, signal),
        (modelToUse, context, options) =>
          this.createModelStream(seed.sessionId, modelToUse, context, options),
        (runId, status, error) => this.port.postMessage({
          type: 'run.status',
          sessionId: seed.sessionId,
          runId,
          status,
          ...(error === undefined ? {} : { error }),
        }),
        (runId, event) => this.port.postMessage({
          type: 'session.event',
          sessionId: seed.sessionId,
          runId,
          event,
        }),
        (message) => this.appendMessage(seed.sessionId, message),
      )
      this.sessionId = seed.sessionId
      this.session = session
      this.respondOk(requestId)
    } catch (error) {
      this.respondError(requestId, error)
    }
  }

  private prompt(requestId: string, sessionId: string, text: string): void {
    const session = this.sessionFor(sessionId)
    if (session === undefined) {
      this.respondError(requestId, new Error(`Unknown session: ${sessionId}`))
      return
    }
    if (session.running) {
      this.respondError(requestId, new Error('Session is already running'))
      return
    }
    this.respondOk(requestId)
    void session.prompt(text)
  }

  private cancel(requestId: string, sessionId: string): void {
    const session = this.sessionFor(sessionId)
    if (session === undefined) {
      this.respondError(requestId, new Error(`Unknown session: ${sessionId}`))
      return
    }
    session.cancel()
    this.respondOk(requestId)
  }

  private closeSession(requestId: string, sessionId: string): void {
    const session = this.sessionFor(sessionId)
    if (session === undefined) {
      this.respondOk(requestId)
      return
    }
    if (session.running) {
      this.respondError(requestId, new Error('Session is already running'))
      return
    }
    this.sessionId = undefined
    this.session = undefined
    this.respondOk(requestId)
  }

  private stop(): void {
    this.shutdown = true
    this.session?.cancel()
    for (const active of this.modelStreams.values()) {
      active.stream.push({
        type: 'error',
        reason: 'aborted',
        error: errorMessage(active.model, 'Agent Worker stopped'),
      })
    }
    this.modelStreams.clear()
    for (const pending of this.pendingHostRequests.values()) {
      pending.reject(new Error('Agent Worker stopped'))
    }
    this.pendingHostRequests.clear()
  }

  private sessionFor(sessionId: string): WorkerSession | undefined {
    return this.sessionId === sessionId ? this.session : undefined
  }

  private async executeTool(
    sessionId: string,
    toolName: string,
    args: unknown,
    signal?: AbortSignal,
  ): Promise<ToolExecutionResult> {
    const result = await this.requestHost({
      type: 'tool.execute',
      sessionId,
      toolName,
      args,
    }, signal)
    return toolExecutionResultSchema.parse(result)
  }

  private createModelStream(
    sessionId: string,
    model: Model<Api>,
    context: TranscriptContext,
    options?: SimpleStreamOptions,
  ): AssistantMessageEventStream {
    const requestId = `worker:model:${randomUUID()}`
    const stream = createAssistantMessageEventStream()
    if (options?.signal?.aborted) {
      stream.push({
        type: 'error',
        reason: 'aborted',
        error: abortedAssistantMessage(model),
      })
      return stream
    }
    this.modelStreams.set(requestId, { stream, model })

    const abort = (): void => {
      const active = this.modelStreams.get(requestId)
      if (active === undefined) return
      this.modelStreams.delete(requestId)
      this.port.postMessage({ type: 'model.abort', requestId })
      stream.push({
        type: 'error',
        reason: 'aborted',
        error: abortedAssistantMessage(model, active.partial),
      })
    }
    options?.signal?.addEventListener('abort', abort, { once: true })

    this.port.postMessage({
      type: 'model.start',
      requestId,
      sessionId,
      selection: { providerId: model.provider, modelId: model.id },
      context,
      options: serializableOptions(options),
    })
    return stream
  }

  private pushModelEvent(requestId: string, rawEvent: unknown): void {
    const active = this.modelStreams.get(requestId)
    if (active === undefined) return
    const event = rawEvent as AssistantMessageEvent
    if ('partial' in event) active.partial = event.partial
    active.stream.push(event)
    if (event.type === 'done' || event.type === 'error') {
      this.modelStreams.delete(requestId)
    }
  }

  private async appendMessage(sessionId: string, message: AgentMessage): Promise<void> {
    await this.requestHost({
      type: 'session.append',
      sessionId,
      message: stripImagePayloads(message),
    })
  }

  private requestHost(message: WorkerRequestInput, signal?: AbortSignal): Promise<unknown> {
    const requestId = `worker:request:${randomUUID()}`
    return new Promise<unknown>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('Operation aborted'))
        return
      }

      const abort = (): void => {
        if (!this.pendingHostRequests.has(requestId)) return
        this.pendingHostRequests.delete(requestId)
        signal?.removeEventListener('abort', abort)
        this.port.postMessage({ type: 'tool.cancel', requestId })
        reject(new Error('Operation aborted'))
      }
      const cleanup = (): void => signal?.removeEventListener('abort', abort)
      this.pendingHostRequests.set(requestId, { resolve, reject, cleanup })
      signal?.addEventListener('abort', abort, { once: true })
      this.port.postMessage({ ...message, requestId } as WorkerToHostMessage)
    })
  }

  private resolveHostRequest(requestId: string, result: unknown): void {
    const pending = this.pendingHostRequests.get(requestId)
    if (pending === undefined) return
    this.pendingHostRequests.delete(requestId)
    pending.cleanup()
    pending.resolve(result)
  }

  private rejectHostRequest(requestId: string, error: string): void {
    const pending = this.pendingHostRequests.get(requestId)
    if (pending === undefined) return
    this.pendingHostRequests.delete(requestId)
    pending.cleanup()
    pending.reject(new Error(error))
  }

  private respondOk(requestId: string, result?: unknown): void {
    this.port.postMessage({
      type: 'request.ok',
      requestId,
      ...(result === undefined ? {} : { result }),
    })
  }

  private respondError(requestId: string, error: unknown): void {
    this.port.postMessage({
      type: 'request.error',
      requestId,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

class WorkerSession {
  readonly agent: Agent
  private activeRunId: string | undefined
  private cancelled = false
  private promptPromise: Promise<void> | undefined

  constructor(
    private readonly seed: WorkerSessionSeed,
    executeTool: (toolName: string, args: unknown, signal?: AbortSignal) => Promise<ToolExecutionResult>,
    createStream: (
      model: Model<Api>,
      context: TranscriptContext,
      options?: SimpleStreamOptions,
    ) => AssistantMessageEventStream,
    reportStatus: (runId: string, status: 'running' | 'idle' | 'failed' | 'cancelled', error?: string) => void,
    reportEvent: (runId: string, event: SessionUiEvent) => void,
    appendMessage: (message: AgentMessage) => Promise<void>,
  ) {
    this.reportStatus = reportStatus
    this.reportEvent = reportEvent
    this.appendMessage = appendMessage
    const model = workerModel(seed.model)
    const contextManager = new ContextManager({
      contextWindow: seed.model.contextWindow,
      maxOutputTokens: seed.model.maxTokens,
    })
    const tools = createTools(executeTool, seed.model.input.includes('image'))
    this.agent = new Agent({
      initialState: {
        systemPrompt: composeWorkerSystemPrompt({
          availableTools: tools.map((entry) => entry.name),
          ...(seed.skillContext === undefined ? {} : { skillIndex: seed.skillContext }),
        }),
        messages: seed.messages as AgentMessage[],
        model,
        thinkingLevel: seed.reasoningEffort ?? 'off',
        tools,
      },
      convertToLlm: (messages) => messages.filter(isLlmMessage) as Message[],
      transformContext: async (messages) => {
        const result = contextManager.transform(messages)
        const runId = this.activeRunId
        if (runId !== undefined) {
          reportEvent(runId, {
            type: 'context.updated',
            tokens: result.tokens,
            budget: result.budget,
            compacted: result.compacted,
          })
        }
        return result.messages
      },
      streamFn: (modelToUse, context, options) =>
        createStream(modelToUse as Model<Api>, context, options),
    })

    this.agent.subscribe(async (event) => {
      const runId = this.activeRunId
      if (runId === undefined) return
      if (event.type === 'message_update') {
        const delta = event.assistantMessageEvent
        if (delta.type === 'text_delta') {
          reportEvent(runId, { type: 'assistant.delta', delta: delta.delta })
        } else if (delta.type === 'thinking_delta') {
          reportEvent(runId, { type: 'assistant.thinking', delta: delta.delta })
        }
      } else if (event.type === 'message_end' && event.message.role !== 'user') {
        if (!isEmptyAbortedMessage(event.message)) await appendMessage(event.message)
      } else if (event.type === 'tool_execution_start') {
        reportEvent(runId, {
          type: 'tool.started',
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          arguments: serializedToolArguments(event.args),
        })
      } else if (event.type === 'tool_execution_end') {
        reportEvent(runId, {
          type: 'tool.finished',
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          isError: event.isError,
          ...(event.result.details === undefined ? {} : { details: event.result.details }),
        })
      }
    })
  }

  private readonly reportStatus: (
    runId: string,
    status: 'running' | 'idle' | 'failed' | 'cancelled',
    error?: string,
  ) => void
  private readonly reportEvent: (runId: string, event: SessionUiEvent) => void
  private readonly appendMessage: (message: AgentMessage) => Promise<void>

  get running(): boolean {
    return this.activeRunId !== undefined
  }

  async prompt(text: string): Promise<void> {
    if (this.activeRunId !== undefined) throw new Error('Session is already running')
    const runId = `run:${randomUUID()}`
    this.activeRunId = runId
    this.cancelled = false
    this.reportStatus(runId, 'running')
    this.promptPromise = this.agent.prompt(text)
      .then(() => {
        if (this.cancelled) this.reportStatus(runId, 'cancelled')
        else this.reportStatus(runId, 'idle')
      })
      .catch((error: unknown) => {
        this.reportStatus(runId, this.cancelled ? 'cancelled' : 'failed', error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        this.activeRunId = undefined
        this.promptPromise = undefined
      })
    await this.promptPromise
  }

  cancel(): void {
    if (this.activeRunId === undefined) return
    this.cancelled = true
    this.agent.abort()
  }
}

function createTools(
  executeTool: (toolName: string, args: unknown, signal?: AbortSignal) => Promise<ToolExecutionResult>,
  supportsImages: boolean,
): AgentTool[] {
  const browserAction = Type.Union([
    Type.Object({ type: Type.Literal('click'), ref: Type.String({ minLength: 1, maxLength: 32 }) }),
    Type.Object({
      type: Type.Literal('type'),
      ref: Type.String({ minLength: 1, maxLength: 32 }),
      text: Type.String({ maxLength: 100_000 }),
      submit: Type.Optional(Type.Boolean()),
    }),
    Type.Object({
      type: Type.Literal('select'),
      ref: Type.String({ minLength: 1, maxLength: 32 }),
      value: Type.String({ maxLength: 10_000 }),
    }),
    Type.Object({
      type: Type.Literal('press'),
      key: Type.String({ minLength: 1, maxLength: 40 }),
      ref: Type.Optional(Type.String({ minLength: 1, maxLength: 32 })),
    }),
    Type.Object({ type: Type.Literal('hover'), ref: Type.String({ minLength: 1, maxLength: 32 }) }),
    Type.Object({
      type: Type.Literal('scroll'),
      direction: Type.Optional(Type.Union([
        Type.Literal('up'), Type.Literal('down'), Type.Literal('left'), Type.Literal('right'),
      ])),
      amount: Type.Optional(Type.Integer({ minimum: 1, maximum: 10_000 })),
    }),
    Type.Object({
      type: Type.Literal('wait'),
      ms: Type.Optional(Type.Integer({ minimum: 0, maximum: 10_000 })),
    }),
  ])
  const tools: AgentTool[] = [
    tool('read_file', 'Read File', 'Read a UTF-8 text file with line numbers. For Office and PDF files, use read_document_text; for images use view_images.', Type.Object({
      path: Type.String({ description: 'Path relative to the managed workspace or an absolute path inside it' }),
      startLine: Type.Optional(Type.Integer({ minimum: 1 })),
      lineCount: Type.Optional(Type.Integer({ minimum: 1, maximum: 5_000 })),
    }), executeTool),
    tool('write_file', 'Write File', 'Create or completely overwrite a UTF-8 text file inside the managed workspace. Creates parent directories.', Type.Object({
      path: Type.String({ minLength: 1, maxLength: 4_000 }),
      content: Type.String({ maxLength: 5_000_000 }),
    }), executeTool),
    tool('edit_file', 'Edit File', 'Apply exact, unique, non-overlapping text replacements to an existing UTF-8 file. Read the file first.', Type.Object({
      path: Type.String({ minLength: 1, maxLength: 4_000 }),
      edits: Type.Array(Type.Object({
        oldText: Type.String({ minLength: 1, maxLength: 500_000 }),
        newText: Type.String({ maxLength: 500_000 }),
      }), { minItems: 1, maxItems: 50 }),
    }), executeTool),
    tool('list_dir', 'List Directory', 'List files and folders in the managed workspace, with bounded depth and entries.', Type.Object({
      path: Type.Optional(Type.String()),
      depth: Type.Optional(Type.Integer({ minimum: 0, maximum: 4 })),
      maxEntries: Type.Optional(Type.Integer({ minimum: 1, maximum: 2_000 })),
    }), executeTool),
    tool('find_files', 'Find Files', 'Find files by glob pattern in the authorized file scope. Respects the root .gitignore and skips generated or sensitive directories.', Type.Object({
      path: Type.Optional(Type.String()),
      pattern: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
      includeDirectories: Type.Optional(Type.Boolean()),
      maxResults: Type.Optional(Type.Integer({ minimum: 1, maximum: 1_000 })),
    }), executeTool),
    tool('search_files', 'Search Files', 'Search UTF-8 file contents in the authorized scope by literal string or regular expression. Supports glob filters, context lines, case folding, and bounded results.', Type.Object({
      path: Type.Optional(Type.String()),
      query: Type.String({ minLength: 1, maxLength: 500 }),
      literal: Type.Optional(Type.Boolean()),
      ignoreCase: Type.Optional(Type.Boolean()),
      glob: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
      context: Type.Optional(Type.Integer({ minimum: 0, maximum: 10 })),
      maxResults: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })),
    }), executeTool),
    tool('memory_search', 'Search Memory', 'Search durable cross-session memory by natural-language query. Use when prior preferences, decisions, or project context may matter.', Type.Object({
      query: Type.Optional(Type.String({ maxLength: 1_000 })),
      scope: Type.Optional(Type.Union([Type.Literal('all'), Type.Literal('global'), Type.Literal('workspace')])),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })),
    }), executeTool),
    tool('memory_save', 'Save Memory', 'Save a stable, reusable preference, fact, procedure, or decision for future sessions. Never save credentials or one-off task state.', Type.Object({
      kind: Type.Union([Type.Literal('preference'), Type.Literal('fact'), Type.Literal('procedure'), Type.Literal('decision'), Type.Literal('project')]),
      scope: Type.Optional(Type.Union([Type.Literal('global'), Type.Literal('workspace')])),
      title: Type.String({ minLength: 1, maxLength: 120 }),
      content: Type.String({ minLength: 1, maxLength: 2_000 }),
      tags: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 40 }), { maxItems: 20 })),
      key: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
      pinned: Type.Optional(Type.Boolean()),
    }), executeTool),
    tool('memory_update', 'Update Memory', 'Correct one existing durable memory after searching it. Pass the id and current version to avoid overwriting a newer change.', Type.Object({
      id: Type.String({ format: 'uuid' }),
      expectedVersion: Type.Integer({ minimum: 1 }),
      title: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
      content: Type.Optional(Type.String({ minLength: 1, maxLength: 2_000 })),
      tags: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 40 }), { maxItems: 20 })),
      pinned: Type.Optional(Type.Boolean()),
      confidence: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
      validUntil: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    }), executeTool),
    tool('memory_forget', 'Forget Memory', 'Archive a specific memory entry by id.', Type.Object({
      id: Type.String({ format: 'uuid' }),
    }), executeTool),
    tool('shell', 'Shell', 'Run a command in the local sandbox. Network is denied. Do not use LibreOffice or soffice for DOCX, PPTX, or XLSX work; use the structured office_* tools instead.', Type.Object({
      command: Type.String({ minLength: 1, maxLength: 20_000 }),
      cwd: Type.Optional(Type.String()),
      timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: 300_000 })),
    }), executeTool),
  ]

  tools.push(tool('session_history', 'Session History', 'Read bounded messages from this Session when a context checkpoint omitted details. Use exact seq ranges from the checkpoint or a narrow query.', Type.Object({
    startSeq: Type.Optional(Type.Integer({ minimum: 1 })),
    endSeq: Type.Optional(Type.Integer({ minimum: 1 })),
    query: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
    role: Type.Optional(Type.Union([
      Type.Literal('user'), Type.Literal('assistant'), Type.Literal('toolResult'), Type.Literal('system'),
    ])),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
  }), executeTool))
  tools.push(tool('skill_list', 'List Skills', 'List enabled local skills. Use this when the user asks for a reusable workflow or when a skill may apply.', Type.Object({
    query: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
  }), executeTool))
  tools.push(tool('skill_read', 'Read Skill', 'Read the full instructions for one enabled skill returned by skill_list.', Type.Object({
    id: Type.String({ minLength: 1, maxLength: 160 }),
  }), executeTool))
  tools.push(tool('skill_file', 'Read Skill File', 'Read a supporting resource listed by skill_read. Only paths inside the skill folder are allowed.', Type.Object({
    id: Type.String({ minLength: 1, maxLength: 160 }),
    path: Type.String({ minLength: 1, maxLength: 1_000 }),
  }), executeTool))
  tools.push(tool('connector_list', 'List Connectors', 'List configured app connectors, their status, capability ids, and capability input schemas. Use this before calling an external app.', Type.Object({}), executeTool))
  tools.push(tool('connector_call', 'Call Connector', 'Invoke one capability returned by connector_list and pass arguments that exactly match its inputSchema. Reads and explicitly direct-write capabilities return data immediately; other external writes queue an approval-backed action.', Type.Object({
    connectorId: Type.String({ minLength: 1, maxLength: 80 }),
    capability: Type.String({ minLength: 1, maxLength: 160 }),
    arguments: Type.Record(Type.String(), Type.Unknown()),
  }), executeTool))

  tools.push(tool('read_document_text', 'Read Document Text', 'Extract text from PDF, DOCX, PPTX, XLSX, or text files. Image-only PDFs return no text so they can be inspected visually.', Type.Object({
    path: Type.String({ minLength: 1, maxLength: 4_000 }),
    maxChars: Type.Optional(Type.Integer({ minimum: 1, maximum: 500_000 })),
  }), executeTool))

  tools.push(tool('office_inspect', 'Inspect Office File', 'Inspect a DOCX, PPTX, or XLSX file. Use before editing and after editing to check structure or issues.', Type.Object({
    path: Type.String({ minLength: 1, maxLength: 4_000 }),
    mode: Type.Optional(Type.Union([
      Type.Literal('text'),
      Type.Literal('annotated'),
      Type.Literal('outline'),
      Type.Literal('stats'),
      Type.Literal('issues'),
    ])),
    start: Type.Optional(Type.Integer({ minimum: 1 })),
    end: Type.Optional(Type.Integer({ minimum: 1 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  }), executeTool))
  tools.push(tool('office_create', 'Create Office File', 'Create a blank DOCX, PPTX, or XLSX file, optionally from a template. Honor an explicit user path exactly; if no path is supplied, Barn chooses a visible default location.', Type.Object({
    format: Type.Union([Type.Literal('docx'), Type.Literal('pptx'), Type.Literal('xlsx')]),
    path: Type.Optional(Type.String({ minLength: 1, maxLength: 4_000 })),
    name: Type.Optional(Type.String({ minLength: 1, maxLength: 180 })),
    templatePath: Type.Optional(Type.String({ minLength: 1, maxLength: 4_000 })),
  }), executeTool))
  tools.push(tool('office_apply', 'Edit Office File',
 'Apply structured edits to an existing Office file. If targetPath is omitted, edit the input file in place. Never create a copy unless the user explicitly requested one. Example operation: {"command":"add","parent":"/","type":"slide","props":{"title":"Quarterly review"}}.', Type.Object({
    path: Type.String({ minLength: 1, maxLength: 4_000 }),
    targetPath: Type.Optional(Type.String({ minLength: 1, maxLength: 4_000 })),
    operations: Type.Array(Type.Object({
      command: Type.Union([
        Type.Literal('add'),
        Type.Literal('set'),
        Type.Literal('remove'),
        Type.Literal('move'),
        Type.Literal('swap'),
      ]),
      path: Type.Optional(Type.String({ minLength: 1 })),
      parent: Type.Optional(Type.String({ minLength: 1 })),
      type: Type.Optional(Type.String({ minLength: 1 })),
      props: Type.Optional(Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Boolean()]))),
      to: Type.Optional(Type.String({ minLength: 1 })),
      from: Type.Optional(Type.String({ minLength: 1 })),
      selector: Type.Optional(Type.String({ minLength: 1 })),
      path2: Type.Optional(Type.String({ minLength: 1 })),
      index: Type.Optional(Type.Integer()),
      after: Type.Optional(Type.String({ minLength: 1 })),
      before: Type.Optional(Type.String({ minLength: 1 })),
    }), { minItems: 1, maxItems: 500 }),
  }), executeTool))

  if (supportsImages) {
    tools.push(tool('view_image', 'View Image', 'Attach a local PNG, JPEG, WebP, or GIF image to the conversation.', Type.Object({
      path: Type.String({ minLength: 1 }),
    }), executeTool))
    tools.push(tool('view_images', 'View Images', 'Attach up to six local images for multimodal inspection.', Type.Object({
      paths: Type.Array(Type.String({ minLength: 1, maxLength: 4_000 }), { minItems: 1, maxItems: 6 }),
    }), executeTool))
    tools.push(tool('view_document_pages', 'View Document Pages', 'Render selected PDF pages as images for multimodal inspection. Use for scanned or image-only PDFs; this is not OCR.', Type.Object({
      path: Type.String({ minLength: 1, maxLength: 4_000 }),
      pages: Type.Optional(Type.Array(Type.Integer({ minimum: 1 }), { maxItems: 12 })),
      maxPages: Type.Optional(Type.Integer({ minimum: 1, maximum: 8 })),
      maxDimension: Type.Optional(Type.Integer({ minimum: 256, maximum: 4_096 })),
    }), executeTool))
    tools.push(tool('office_render', 'Render Office Pages', 'Render selected DOCX, PPTX, or XLSX pages as images for visual verification.', Type.Object({
      path: Type.String({ minLength: 1, maxLength: 4_000 }),
      pages: Type.Optional(Type.Array(Type.Integer({ minimum: 1 }), { maxItems: 12 })),
      maxPages: Type.Optional(Type.Integer({ minimum: 1, maximum: 8 })),
      maxWidth: Type.Optional(Type.Integer({ minimum: 256, maximum: 4_096 })),
    }), executeTool))
  }

  tools.push(tool('browser_open', 'Open Browser', 'Open the visible built-in browser and navigate to a URL. Follow with browser_observe before interacting.', Type.Object({
    url: Type.String({ minLength: 1, maxLength: 20_000 }),
  }), executeTool))
  tools.push(tool('browser_observe', 'Observe Browser', 'Return the current page URL, title, visible text, and compact interactive elements with stable refs. Prefer this over screenshots for page-state reasoning.', Type.Object({
    textLimit: Type.Optional(Type.Integer({ minimum: 500, maximum: 20_000 })),
    maxElements: Type.Optional(Type.Integer({ minimum: 1, maximum: 300 })),
  }), executeTool))
  tools.push(tool('browser_act', 'Act In Browser', 'Perform one or more semantic browser actions using refs returned by browser_observe. Ref values are short ids such as e1.', Type.Object({
    actions: Type.Array(browserAction, { minItems: 1, maxItems: 12 }),
  }), executeTool))
  tools.push(tool('browser_read', 'Read Browser Page', 'Read bounded visible text from the current page when the compact observation is insufficient.', Type.Object({
    maxChars: Type.Optional(Type.Integer({ minimum: 500, maximum: 50_000 })),
  }), executeTool))
  tools.push(tool('browser_tab', 'Manage Browser Tabs', 'List, create, select, or close browser tabs. Use select before acting on another tab.', Type.Object({
    action: Type.Union([Type.Literal('list'), Type.Literal('new'), Type.Literal('select'), Type.Literal('close')]),
    url: Type.Optional(Type.String({ minLength: 1, maxLength: 20_000 })),
    tabId: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
  }), executeTool))
  tools.push(tool('browser_upload', 'Upload Browser File', 'Set a file input using a ref returned by browser_observe. The path must be inside the authorized workspace. Use browse/observe first to identify the file input.', Type.Object({
    ref: Type.String({ pattern: '^e\\d+$', maxLength: 32 }),
    path: Type.String({ minLength: 1, maxLength: 4_000 }),
  }), executeTool))
  if (supportsImages) {
    tools.push(tool('browser_screenshot', 'Browser Screenshot', 'Capture the visible browser page as an image for visual verification. Use only when semantic observation is insufficient.', Type.Object({}), executeTool))
  }
  return tools
}

function tool(
  name: string,
  label: string,
  description: string,
  parameters: ReturnType<typeof Type.Object>,
  executeTool: (toolName: string, args: unknown, signal?: AbortSignal) => Promise<ToolExecutionResult>,
): AgentTool {
  return {
    name,
    label,
    description,
    parameters,
    executionMode: 'sequential',
    execute: async (_toolCallId, args, signal) => {
      const result = await executeTool(name, args, signal)
      return {
        content: result.content,
        details: (result.details ?? null) as never,
        ...(result.isError === true ? { isError: true } : {}),
      }
    },
  }
}

function workerModel(descriptor: WorkerSessionSeed['model']): Model<Api> {
  return {
    id: descriptor.id,
    name: descriptor.name,
    api: descriptor.api as Api,
    provider: descriptor.providerId as never,
    baseUrl: 'worker://host',
    reasoning: descriptor.reasoning,
    input: descriptor.input,
    cost: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    },
    contextWindow: descriptor.contextWindow,
    maxTokens: descriptor.maxTokens,
  }
}

function isLlmMessage(message: AgentMessage): boolean {
  return message.role === 'system'
    || message.role === 'user'
    || message.role === 'assistant'
    || message.role === 'toolResult'
}

function serializableOptions(options: SimpleStreamOptions | undefined): Record<string, unknown> {
  if (options === undefined) return {}
  const serializable = JSON.parse(JSON.stringify(options)) as Record<string, unknown>
  delete serializable.signal
  return serializable
}

function serializedToolArguments(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return ''
  }
}

function requestIdFromUnknown(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || !('requestId' in value)) return undefined
  const requestId = (value as { requestId?: unknown }).requestId
  return typeof requestId === 'string' && requestId.length > 0 ? requestId : undefined
}

function errorMessage(model: Model<Api>, message: string): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text: message }],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'error',
    errorMessage: message,
    timestamp: Date.now(),
  }
}

function abortedAssistantMessage(model: Model<Api>, partial?: AssistantMessage): AssistantMessage {
  if (partial !== undefined) {
    const { errorMessage: _errorMessage, ...rest } = partial
    return { ...rest, stopReason: 'aborted' }
  }
  return {
    role: 'assistant',
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'aborted',
    timestamp: Date.now(),
  }
}

function isEmptyAbortedMessage(message: AgentMessage): boolean {
  if (message.role !== 'assistant' || message.stopReason !== 'aborted') return false
  return message.content.length === 0
}

function stripImagePayloads(message: AgentMessage): AgentMessage {
  if (message.role !== 'toolResult') return message
  return {
    ...message,
    content: message.content.map((content) => content.type === 'image'
      ? { type: 'text', text: '[image omitted from persisted transcript]' }
      : content),
  }
}
