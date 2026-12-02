import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAssistantMessageEventStream, type AssistantMessage, type Context, type SimpleStreamOptions } from '@earendil-works/pi-ai'
import { describe, expect, it, vi } from 'vitest'
import type { HostToWorkerMessage, WorkerToHostMessage } from '../../src/shared/agent-protocol'
import type { ModelSelection, SessionLiveEvent } from '../../src/shared/models'
import type { ModelService } from '../../src/main/models/model-service'
import { AesGcmEventCipher } from '../../src/main/session/event-cipher'
import { SessionStore } from '../../src/main/session/session-store'
import { ToolService } from '../../src/main/tools/tool-service'
import type { ShellService } from '../../src/main/sandbox/shell-service'
import { AgentService } from '../../src/main/worker/agent-service'
import type { WorkerTransport } from '../../src/main/worker/worker-supervisor'
import { WorkerSupervisor } from '../../src/main/worker/worker-supervisor'
import {
  SessionRuntimeManager,
  type SessionRuntimeSupervisor,
} from '../../src/main/worker/session-runtime-manager'
import { MemoryService } from '../../src/main/memory/memory-service'
import { WorkerRuntime, type WorkerPort } from '../../src/worker/worker-runtime'
import { ThreadService } from '../../src/main/threads/thread-service'

function runtimeFor(
  supervisor: Partial<SessionRuntimeSupervisor> & Pick<SessionRuntimeSupervisor, 'onMessage' | 'onStatus'>,
): SessionRuntimeManager {
  const normalized: SessionRuntimeSupervisor = {
    start: () => supervisor.start?.() ?? Promise.resolve(),
    openSession: (seed) => supervisor.openSession?.(seed) ?? Promise.resolve(),
    prompt: (sessionId, text) => supervisor.prompt?.(sessionId, text) ?? Promise.resolve(),
    cancel: (sessionId) => supervisor.cancel?.(sessionId) ?? Promise.resolve(),
    closeSession: (sessionId) => supervisor.closeSession?.(sessionId) ?? Promise.resolve(),
    post: (message) => supervisor.post?.(message),
    stop: () => supervisor.stop?.() ?? Promise.resolve(),
    onMessage: (listener) => supervisor.onMessage(listener),
    onStatus: (listener) => supervisor.onStatus(listener),
  }
  return new SessionRuntimeManager({
    createSupervisor: () => normalized,
  })
}

class PairedHostTransport implements WorkerTransport {
  private messageListener: ((message: unknown) => void) | undefined
  private exitListener: ((code: number | null) => void) | undefined
  private queue: unknown[] = []
  readonly workerPort: WorkerPort

  constructor() {
    this.workerPort = {
      postMessage: (message: WorkerToHostMessage) => {
        if (this.messageListener === undefined) this.queue.push(message)
        else this.messageListener(message)
      },
      onMessage: (listener) => {
        this.workerMessageListener = listener
        return () => { this.workerMessageListener = undefined }
      },
    }
  }

  private workerMessageListener: ((message: unknown) => void) | undefined

  postMessage(message: HostToWorkerMessage): void {
    this.workerMessageListener?.(message)
  }

  kill(): void {}

  onMessage(listener: (message: unknown) => void): () => void {
    this.messageListener = listener
    for (const message of this.queue) listener(message)
    this.queue = []
    return () => { this.messageListener = undefined }
  }

  onExit(listener: (code: number | null) => void): () => void {
    this.exitListener = listener
    return () => { this.exitListener = undefined }
  }
}

function assistant(text: string): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'openai-responses',
    provider: 'openai',
    model: 'test-model',
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: Date.now(),
  }
}

function fakeModels(): ModelService {
  const selection: ModelSelection = { providerId: 'openai', modelId: 'test-model' }
  return {
    getSnapshot: async () => ({
      providers: [],
      defaultModel: selection,
      modelSettingsVersion: 1,
    }),
    getModelDescriptor: () => ({
      id: 'test-model',
      name: 'Test Model',
      providerId: 'openai',
      api: 'openai-responses',
      reasoning: false,
      reasoningEfforts: [],
      contextWindow: 128_000,
      maxTokens: 8_000,
      input: ['text'],
    }),
    getModelFingerprint: () => 'openai:test-model:test',
    streamSimple: (_selection: ModelSelection, _context: Context, _options?: SimpleStreamOptions) => {
      const stream = createAssistantMessageEventStream()
      const partial = assistant('')
      stream.push({ type: 'start', partial })
      stream.push({ type: 'text_start', contentIndex: 0, partial })
      stream.push({ type: 'text_delta', contentIndex: 0, delta: 'Hello from Barn', partial: assistant('Hello from Barn') })
      stream.push({ type: 'text_end', contentIndex: 0, content: 'Hello from Barn', partial: assistant('Hello from Barn') })
      stream.push({ type: 'done', reason: 'stop', message: assistant('Hello from Barn') })
      return stream
    },
  } as unknown as ModelService
}

class RecordingSupervisor implements SessionRuntimeSupervisor {
  readonly prompts: string[] = []
  readonly cancels: string[] = []
  readonly closes: string[] = []
  private readonly messageListeners = new Set<(message: WorkerToHostMessage) => void>()
  private readonly statusListeners = new Set<(status: import('../../src/main/worker/worker-supervisor').WorkerSupervisorStatus) => void>()

  constructor(readonly runtimeId: string) {}

  async start(): Promise<void> {
    for (const listener of this.statusListeners) listener({ state: 'ready' })
  }

  async openSession(_seed: Parameters<SessionRuntimeSupervisor['openSession']>[0]): Promise<void> {}

  async prompt(sessionId: string, text: string): Promise<void> {
    this.prompts.push(`${sessionId}:${text}`)
  }

  async cancel(sessionId: string): Promise<void> {
    this.cancels.push(sessionId)
  }

  async closeSession(sessionId: string): Promise<void> {
    this.closes.push(sessionId)
  }

  post(_message: HostToWorkerMessage): void {}

  async stop(): Promise<void> {
    for (const listener of this.statusListeners) listener({ state: 'stopped' })
  }

  onMessage(listener: (message: WorkerToHostMessage) => void): () => void {
    this.messageListeners.add(listener)
    return () => this.messageListeners.delete(listener)
  }

  onStatus(listener: (status: import('../../src/main/worker/worker-supervisor').WorkerSupervisorStatus) => void): () => void {
    this.statusListeners.add(listener)
    return () => this.statusListeners.delete(listener)
  }

  finish(sessionId: string): void {
    for (const listener of this.messageListeners) listener({
      type: 'run.status',
      sessionId,
      runId: `run-${sessionId}`,
      status: 'idle',
    })
  }
}

async function routingHarness() {
  const directory = await mkdtemp(join(tmpdir(), 'barn-agent-routing-'))
  const workspace = join(directory, 'workspace')
  const output = join(directory, 'output')
  const temp = join(directory, 'temp')
  await Promise.all([mkdir(workspace), mkdir(output), mkdir(temp)])
  const sessions = new SessionStore(join(directory, 'sessions.db'), new AesGcmEventCipher(randomBytes(32)))
  await sessions.initialize()
  const supervisors: RecordingSupervisor[] = []
  const runtime = new SessionRuntimeManager({
    createSupervisor: (runtimeId) => {
      const supervisor = new RecordingSupervisor(runtimeId)
      supervisors.push(supervisor)
      return supervisor
    },
  })
  const tools = new ToolService({
    workspaceRoot: workspace,
    outputRoot: output,
    privateTempRoot: temp,
    shell: { run: vi.fn() } as unknown as ShellService,
  })
  const agent = new AgentService(runtime, fakeModels(), sessions, tools)
  return { sessions, supervisors, runtime, agent }
}

describe('AgentService integration', () => {
  it('injects relevant cross-session memory into the next prompt', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'barn-agent-memory-'))
    const workspace = join(directory, 'workspace')
    const output = join(directory, 'output')
    const temp = join(directory, 'temp')
    await Promise.all([mkdir(workspace), mkdir(output), mkdir(temp)])
    const sessions = new SessionStore(join(directory, 'sessions.db'), new AesGcmEventCipher(randomBytes(32)))
    await sessions.initialize()
    const memory = new MemoryService(sessions.memories)
    memory.setSettings({ enabled: true, useMemories: true })
    memory.save({
      kind: 'preference',
      scope: 'workspace',
      workspacePath: workspace,
      title: 'Summary style',
      content: 'Prefer concise bullet summaries.',
      key: 'summary-style',
    })
    const prompt = vi.fn(async (_sessionId: string, _text: string) => undefined)
    const supervisor = {
      onMessage: () => () => undefined,
      onStatus: () => () => undefined,
      openSession: vi.fn(async () => undefined),
      prompt,
    } as unknown as WorkerSupervisor
    const tools = new ToolService({
      workspaceRoot: workspace,
      outputRoot: output,
      privateTempRoot: temp,
      shell: { run: vi.fn() } as unknown as ShellService,
      memory,
    })
    const agent = new AgentService(runtimeFor(supervisor as unknown as Partial<SessionRuntimeSupervisor> & Pick<SessionRuntimeSupervisor, 'onMessage' | 'onStatus'>), fakeModels(), sessions, tools, memory)

    await agent.prompt(randomUUID(), 'Summarize this document', [], workspace)

    expect(prompt).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('<memory_context>'),
    )
    expect(prompt.mock.calls[0]?.[1]).toContain('Prefer concise bullet summaries')
    sessions.close()
  })

  it('opens the Worker with the enabled local skill catalog as session context', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'barn-agent-skills-'))
    const workspace = join(directory, 'workspace')
    const output = join(directory, 'output')
    const temp = join(directory, 'temp')
    await Promise.all([mkdir(workspace), mkdir(output), mkdir(temp)])
    const sessions = new SessionStore(join(directory, 'sessions.db'), new AesGcmEventCipher(randomBytes(32)))
    await sessions.initialize()
    const prompt = vi.fn(async (_sessionId: string, _text: string) => undefined)
    const openSession = vi.fn(async () => undefined)
    const supervisor = {
      onMessage: () => () => undefined,
      onStatus: () => () => undefined,
      openSession,
      prompt,
    } as unknown as WorkerSupervisor
    const tools = new ToolService({
      workspaceRoot: workspace,
      outputRoot: output,
      privateTempRoot: temp,
      shell: { run: vi.fn() } as unknown as ShellService,
    })
    const skills = {
      agentContext: () => '<available_skills>\n- Release notes (local:agents:release-notes)\n</available_skills>',
      getRevision: () => 'skills:1',
    }
    const agent = new AgentService(runtimeFor(supervisor as unknown as Partial<SessionRuntimeSupervisor> & Pick<SessionRuntimeSupervisor, 'onMessage' | 'onStatus'>), fakeModels(), sessions, tools, undefined, undefined, skills)

    await agent.prompt(randomUUID(), 'Draft release notes')

    expect(openSession).toHaveBeenCalledWith(expect.objectContaining({
      skillContext: expect.stringContaining('local:agents:release-notes'),
      skillRevision: 'skills:1',
    }))
    expect(prompt.mock.calls[0]?.[1]).not.toContain('<available_skills>')
    sessions.close()
  })

  it('injects bounded parent-session context into a side-chat prompt', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'barn-agent-parent-context-'))
    const workspace = join(directory, 'workspace')
    const output = join(directory, 'output')
    const temp = join(directory, 'temp')
    await Promise.all([mkdir(workspace), mkdir(output), mkdir(temp)])

    const sessions = new SessionStore(join(directory, 'sessions.db'), new AesGcmEventCipher(randomBytes(32)))
    await sessions.initialize()
    const parent = sessions.createSession('Parent conversation')
    sessions.append(parent.id, [{
      type: 'agent.message',
      data: {
        message: {
          role: 'user',
          content: 'The parent-only launch code is 4721.',
          timestamp: Date.now(),
        },
      },
    }])
    const child = sessions.ensureSession(randomUUID(), 'Side chat', undefined, parent.id)
    const prompt = vi.fn(async (_sessionId: string, _text: string) => undefined)
    const supervisor = {
      onMessage: () => () => undefined,
      onStatus: () => () => undefined,
      openSession: vi.fn(async () => undefined),
      prompt,
    } as unknown as WorkerSupervisor
    const tools = new ToolService({
      workspaceRoot: workspace,
      outputRoot: output,
      privateTempRoot: temp,
      shell: { run: vi.fn() } as unknown as ShellService,
    })
    const agent = new AgentService(runtimeFor(supervisor as unknown as Partial<SessionRuntimeSupervisor> & Pick<SessionRuntimeSupervisor, 'onMessage' | 'onStatus'>), fakeModels(), sessions, tools)

    await agent.prompt(child.id, 'What is the launch code?')

    expect(prompt).toHaveBeenCalledWith(
      child.id,
      expect.stringContaining('The parent-only launch code is 4721.'),
    )
    expect(prompt.mock.calls[0]?.[1]).toContain('<parent_session_context>')
    sessions.close()
  })

  it('honors cancellation while the Worker session is still opening', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'barn-agent-cancel-start-'))
    const workspace = join(directory, 'workspace')
    const output = join(directory, 'output')
    const temp = join(directory, 'temp')
    await Promise.all([mkdir(workspace), mkdir(output), mkdir(temp)])

    const sessions = new SessionStore(join(directory, 'sessions.db'), new AesGcmEventCipher(randomBytes(32)))
    await sessions.initialize()
    let releaseOpen: (() => void) | undefined
    const openGate = new Promise<void>((resolve) => { releaseOpen = resolve })
    const prompt = vi.fn(async (_sessionId: string, _text: string) => undefined)
    const cancel = vi.fn(async (_sessionId: string) => undefined)
    const supervisor = {
      onMessage: () => () => undefined,
      onStatus: () => () => undefined,
      openSession: vi.fn(async () => openGate),
      prompt,
      cancel,
    } as unknown as WorkerSupervisor
    const tools = new ToolService({
      workspaceRoot: workspace,
      outputRoot: output,
      privateTempRoot: temp,
      shell: { run: vi.fn() } as unknown as ShellService,
    })
    const agent = new AgentService(runtimeFor(supervisor as unknown as Partial<SessionRuntimeSupervisor> & Pick<SessionRuntimeSupervisor, 'onMessage' | 'onStatus'>), fakeModels(), sessions, tools)
    const statuses: string[] = []
    agent.onLiveEvent((event) => {
      if (event.type === 'run.status') statuses.push(event.status)
    })

    const sessionId = randomUUID()
    const starting = agent.prompt(sessionId, 'Hello')
    await vi.waitFor(() => expect(supervisor.openSession).toHaveBeenCalled())
    await agent.cancel(sessionId)
    releaseOpen?.()
    const summary = await starting

    expect(prompt).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
    expect(statuses).toEqual(['cancelled'])
    expect(summary.status).toBe('idle')
    sessions.close()
  })

  it('forwards a Worker tool cancellation to the running Host tool', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'barn-agent-cancel-tool-'))
    const workspace = join(directory, 'workspace')
    const output = join(directory, 'output')
    const temp = join(directory, 'temp')
    await Promise.all([mkdir(workspace), mkdir(output), mkdir(temp)])

    const sessions = new SessionStore(join(directory, 'sessions.db'), new AesGcmEventCipher(randomBytes(32)))
    await sessions.initialize()
    let workerMessage: ((message: WorkerToHostMessage) => void) | undefined
    const supervisor = {
      onMessage: (listener: (message: WorkerToHostMessage) => void) => {
        workerMessage = listener
        return () => { workerMessage = undefined }
      },
      onStatus: () => () => undefined,
      post: vi.fn(),
    } as unknown as WorkerSupervisor
    const shellRun = vi.fn((request: { command: string; cwd: string; signal?: AbortSignal }) =>
      new Promise((resolve) => {
        request.signal?.addEventListener('abort', () => resolve({
          command: request.command,
          cwd: request.cwd,
          exitCode: null,
          stdout: '',
          stderr: '',
          timedOut: false,
          aborted: true,
          sandbox: { backend: 'test', mode: 'workspace-write' },
        }), { once: true })
      }))
    const tools = new ToolService({
      workspaceRoot: workspace,
      outputRoot: output,
      privateTempRoot: temp,
      shell: { run: shellRun } as unknown as ShellService,
    })
    const agent = new AgentService(runtimeFor(supervisor as unknown as Partial<SessionRuntimeSupervisor> & Pick<SessionRuntimeSupervisor, 'onMessage' | 'onStatus'>), fakeModels(), sessions, tools)
    const sessionId = sessions.createSession('Tool cancellation', randomUUID()).id
    await agent.reserveSession(sessionId)

    workerMessage?.({
      type: 'tool.execute',
      requestId: 'worker:request:tool-1',
      sessionId,
      toolName: 'shell',
      args: { command: 'sleep 10' },
    })
    await vi.waitFor(() => expect(shellRun).toHaveBeenCalled())
    const signal = shellRun.mock.calls[0]?.[0].signal
    expect(signal?.aborted).toBe(false)

    workerMessage?.({ type: 'tool.cancel', requestId: 'worker:request:tool-1' })

    expect(signal?.aborted).toBe(true)
    expect(supervisor.post).not.toHaveBeenCalled()
    sessions.close()
  })

  it('runs a prompt through the Worker and persists the conversation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'barn-agent-service-'))
    const workspace = join(directory, 'workspace')
    const output = join(directory, 'output')
    const temp = join(directory, 'temp')
    await Promise.all([mkdir(workspace), mkdir(output), mkdir(temp)])

    const sessions = new SessionStore(join(directory, 'sessions.db'), new AesGcmEventCipher(randomBytes(32)))
    await sessions.initialize()
    const sessionId = randomUUID()
    const transport = new PairedHostTransport()
    const runtime = new WorkerRuntime(transport.workerPort)
    const supervisor = new WorkerSupervisor({
      createTransport: () => transport,
      autoRestart: false,
    })
    const tools = new ToolService({
      workspaceRoot: workspace,
      outputRoot: output,
      privateTempRoot: temp,
      shell: { run: vi.fn() } as unknown as ShellService,
    })
    const threads = new ThreadService(sessions.threads)
    const agent = new AgentService(runtimeFor(supervisor as unknown as Partial<SessionRuntimeSupervisor> & Pick<SessionRuntimeSupervisor, 'onMessage' | 'onStatus'>), fakeModels(), sessions, tools, undefined, threads)
    const statuses: string[] = []
    const liveEvents: SessionLiveEvent[] = []
    agent.onLiveEvent((event) => {
      liveEvents.push(event)
      if (event.type === 'run.status') statuses.push(event.status)
    })

    const starting = agent.start()
    await vi.waitFor(() => expect(transport.workerPort).toBeDefined())
    runtime.start()
    await starting
    await agent.prompt(sessionId, 'Hello')

    await vi.waitFor(() => expect(statuses).toContain('idle'))
    const firstDelta = liveEvents.findIndex((event) => event.type === 'assistant.delta')
    const idle = liveEvents.findIndex((event) => event.type === 'run.status' && event.status === 'idle')
    expect(firstDelta).toBeGreaterThanOrEqual(0)
    expect(idle).toBeGreaterThan(firstDelta)
    expect(liveEvents.slice(firstDelta, idle).filter((event) => event.type === 'session.updated')).toEqual([])
    expect(liveEvents.filter((event) => event.type === 'session.updated')).toHaveLength(2)
    const events = agent.getEvents(sessionId)
    expect(events.map((event) => event.type)).toEqual(['agent.message', 'agent.message'])
    expect(events[1]?.data).toMatchObject({
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Hello from Barn' }],
      },
    })
    await vi.waitFor(() => expect(threads.getSnapshot().messages.map((item) => ({ role: item.role, content: item.content }))).toEqual([
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hello from Barn' },
    ]))

    await agent.stop()
    sessions.close()
  })

  it('routes each Session to its own runtime and reuses it by Session identity', async () => {
    const h = await routingHarness()
    const sessionA = h.sessions.createSession('A').id
    const sessionB = h.sessions.createSession('B').id

    await h.agent.prompt(sessionA, 'First A')
    await h.agent.prompt(sessionA, 'Second A')
    await h.agent.prompt(sessionB, 'First B')
    await h.agent.cancel(sessionA)

    expect(h.supervisors).toHaveLength(2)
    expect(h.supervisors[0]?.runtimeId).toBe(`runtime:${sessionA}`)
    expect(h.supervisors[1]?.runtimeId).toBe(`runtime:${sessionB}`)
    expect(h.supervisors[0]?.prompts).toHaveLength(2)
    expect(h.supervisors[1]?.prompts).toHaveLength(1)
    expect(h.supervisors[0]?.cancels).toEqual([sessionA])
    expect(h.supervisors[1]?.cancels).toEqual([])

    h.supervisors[0]?.finish(sessionA)
    h.supervisors[1]?.finish(sessionB)
    await h.agent.closeSession(sessionA)
    expect(h.supervisors[0]?.closes).toEqual([sessionA])
    expect(h.runtime.snapshot().map((runtime) => runtime.sessionId)).toEqual([sessionB])

    await h.agent.stop()
    h.sessions.close()
  })
})
