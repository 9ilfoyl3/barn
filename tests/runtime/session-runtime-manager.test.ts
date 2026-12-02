import { describe, expect, it, vi } from 'vitest'
import type {
  HostToWorkerMessage,
  WorkerSessionSeed,
  WorkerToHostMessage,
} from '../../src/shared/agent-protocol'
import type { SessionRuntimeLiveEvent } from '../../src/shared/models'
import {
  SessionRuntimeManager,
  type SessionRuntimeSupervisor,
} from '../../src/main/worker/session-runtime-manager'
import type { WorkerSupervisorStatus } from '../../src/main/worker/worker-supervisor'

class FakeSupervisor implements SessionRuntimeSupervisor {
  readonly seeds: WorkerSessionSeed[] = []
  readonly sent: string[] = []
  readonly stopped = vi.fn(async () => {
    this.emitStatus({ state: 'stopped' })
  })

  async stop(): Promise<void> {
    await this.stopped()
  }
  private readonly messageListeners = new Set<(message: WorkerToHostMessage) => void>()
  private readonly statusListeners = new Set<(status: WorkerSupervisorStatus) => void>()

  constructor(readonly runtimeId: string) {}

  async start(): Promise<void> {
    this.emitStatus({ state: 'starting' })
    this.emitStatus({ state: 'ready' })
  }

  async openSession(seed: WorkerSessionSeed): Promise<void> {
    this.seeds.push(seed)
  }

  async prompt(_sessionId: string, text: string): Promise<void> {
    this.sent.push(text)
  }

  async cancel(_sessionId: string): Promise<void> {
    this.sent.push('cancel')
  }

  async closeSession(_sessionId: string): Promise<void> {
    this.sent.push('close')
  }

  post(_message: HostToWorkerMessage): void {}

  onMessage(listener: (message: WorkerToHostMessage) => void): () => void {
    this.messageListeners.add(listener)
    return () => this.messageListeners.delete(listener)
  }

  onStatus(listener: (status: WorkerSupervisorStatus) => void): () => void {
    this.statusListeners.add(listener)
    return () => this.statusListeners.delete(listener)
  }

  emitMessage(message: WorkerToHostMessage): void {
    for (const listener of this.messageListeners) listener(message)
  }

  crash(error = 'utility process exited'): void {
    this.emitStatus({ state: 'crashed', error, willRestart: false })
  }

  private emitStatus(status: WorkerSupervisorStatus): void {
    for (const listener of this.statusListeners) listener(status)
  }
}

function createSeed(sessionId: string): WorkerSessionSeed {
  return {
    sessionId,
    messages: [],
    model: {
      id: 'test-model',
      name: 'Test Model',
      providerId: 'openai',
      api: 'openai-responses',
      reasoning: false,
      reasoningEfforts: [],
      contextWindow: 128_000,
      maxTokens: 8_000,
      input: ['text'],
    },
  }
}

function harness(options: { idleMs?: number } = {}) {
  const supervisors: FakeSupervisor[] = []
  const manager = new SessionRuntimeManager({
    createSupervisor: (runtimeId) => {
      const supervisor = new FakeSupervisor(runtimeId)
      supervisors.push(supervisor)
      return supervisor
    },
    ...(options.idleMs === undefined ? {} : { idleMs: options.idleMs }),
  })
  return { manager, supervisors }
}

describe('SessionRuntimeManager', () => {
  it('creates one runtime per Session', async () => {
    const h = harness()
    await h.manager.ensureStarted('session-a', createSeed('session-a'))
    await h.manager.ensureStarted('session-b', createSeed('session-b'))

    expect(h.supervisors).toHaveLength(2)
    expect(h.manager.snapshot()).toMatchObject([
      { runtimeId: 'runtime:session-a', sessionId: 'session-a' },
      { runtimeId: 'runtime:session-b', sessionId: 'session-b' },
    ])
  })

  it('reuses the existing runtime for duplicate starts and prompts', async () => {
    const h = harness()
    const first = await h.manager.ensureStarted('session-a', createSeed('session-a'))
    const second = await h.manager.ensureStarted('session-a', createSeed('session-a'))
    await h.manager.prompt('session-a', 'Continue')

    expect(first.runtimeId).toBe(second.runtimeId)
    expect(h.supervisors).toHaveLength(1)
    expect(h.supervisors[0]?.seeds).toHaveLength(1)
    expect(h.supervisors[0]?.sent).toEqual(['Continue'])
  })

  it('rejects prompts for unknown Sessions', async () => {
    const h = harness()
    await expect(h.manager.prompt('missing', 'Hello')).rejects.toThrow('not started')
  })

  it('closes only the selected Session runtime', async () => {
    const h = harness()
    await h.manager.ensureStarted('session-a', createSeed('session-a'))
    await h.manager.ensureStarted('session-b', createSeed('session-b'))

    await h.manager.closeSession('session-a')

    expect(h.manager.snapshot().map((runtime) => runtime.sessionId)).toEqual(['session-b'])
    expect(h.supervisors[0]?.sent).toContain('close')
    expect(h.supervisors[1]?.stopped).not.toHaveBeenCalled()
  })

  it('emits runtime identity with live message events', async () => {
    const h = harness()
    await h.manager.ensureStarted('session-a', createSeed('session-a'))
    const events: Array<{ runtimeId: string; sessionId: string }> = []
    h.manager.onMessage((event) => events.push(event))

    h.supervisors[0]?.emitMessage({
      type: 'run.status',
      sessionId: 'session-a',
      runId: 'run-1',
      status: 'idle',
    })

    expect(events).toMatchObject([{
      runtimeId: 'runtime:session-a',
      sessionId: 'session-a',
      message: { type: 'run.status', status: 'idle' },
    }])
  })

  it('emits an unexpected exit only for the crashed runtime', async () => {
    const h = harness()
    await h.manager.ensureStarted('session-a', createSeed('session-a'))
    await h.manager.ensureStarted('session-b', createSeed('session-b'))
    const events: SessionRuntimeLiveEvent[] = []
    h.manager.onEvent((event) => events.push(event))

    h.supervisors[0]?.crash('boom')

    expect(events.at(-1)).toMatchObject({
      type: 'runtime.exited',
      runtimeId: 'runtime:session-a',
      sessionId: 'session-a',
      expected: false,
    })
    expect(h.manager.snapshot().map((runtime) => runtime.sessionId)).toEqual(['session-b'])
  })

  it('closes an idle runtime and recreates it from the supplied durable seed', async () => {
    vi.useFakeTimers()
    const h = harness({ idleMs: 1_000 })
    await h.manager.ensureStarted('session-a', {
      ...createSeed('session-a'),
      messages: [{ role: 'user', content: 'before crash' }],
    })
    h.supervisors[0]?.emitMessage({
      type: 'run.status',
      sessionId: 'session-a',
      runId: 'run-1',
      status: 'idle',
    })

    await vi.advanceTimersByTimeAsync(1_000)
    expect(h.manager.snapshot()).toEqual([])

    h.supervisors[0]?.crash('recover me')
    await h.manager.ensureStarted('session-a', {
      ...createSeed('session-a'),
      messages: [{ role: 'user', content: 'durable transcript' }],
    })

    expect(h.supervisors).toHaveLength(2)
    expect(h.supervisors[1]?.seeds[0]?.messages).toEqual([{ role: 'user', content: 'durable transcript' }])
    vi.useRealTimers()
  })

  it('prewarms an unassigned runtime and claims it once', async () => {
    const h = harness()
    await h.manager.prewarm(1)

    expect(h.supervisors).toHaveLength(1)
    expect(h.supervisors[0]?.seeds).toHaveLength(0)
    expect(h.manager.snapshot()).toEqual([])
    expect(h.manager.prewarmedCount()).toBe(1)

    const claimed = await h.manager.ensureStarted('session-a', createSeed('session-a'))
    expect(claimed.runtimeId).toContain('runtime:warm:')
    expect(h.supervisors[0]?.seeds).toHaveLength(1)
    expect(h.manager.prewarmedCount()).toBe(0)

    await h.manager.ensureStarted('session-b', createSeed('session-b'))
    expect(h.supervisors).toHaveLength(2)
  })

  it('drains an active runtime after its current turn and rejects new prompts', async () => {
    const h = harness()
    const runtime = await h.manager.ensureStarted('session-a', createSeed('session-a'))
    await h.manager.prompt('session-a', 'Long turn')

    const draining = h.manager.drainRuntime(runtime.runtimeId)
    await expect(h.manager.prompt('session-a', 'Too late')).rejects.toThrow('draining')

    h.supervisors[0]?.emitMessage({
      type: 'run.status',
      sessionId: 'session-a',
      runId: 'run-1',
      status: 'idle',
    })
    await draining

    expect(h.supervisors[0]?.sent).toContain('close')
    expect(h.supervisors[0]?.stopped).toHaveBeenCalledOnce()
    expect(h.manager.snapshot()).toEqual([])
  })

  it('bounds graceful shutdown and then kills an unfinished turn', async () => {
    const h = harness()
    await h.manager.ensureStarted('session-a', createSeed('session-a'))
    await h.manager.prompt('session-a', 'Still running')

    await h.manager.shutdown(10)

    expect(h.supervisors[0]?.stopped).toHaveBeenCalledOnce()
    expect(h.manager.snapshot()).toEqual([])
  })

  it('stops prewarmed runtimes during manager shutdown', async () => {
    const h = harness()
    await h.manager.prewarm(2)
    await h.manager.stop()

    expect(h.manager.prewarmedCount()).toBe(0)
    expect(h.supervisors.every((supervisor) => supervisor.stopped.mock.calls.length === 1)).toBe(true)
  })

  it('does not impose a fixed runtime-count cap', async () => {
    const h = harness()
    await h.manager.ensureStarted('session-a', createSeed('session-a'))
    h.supervisors[0]?.emitMessage({
      type: 'run.status',
      sessionId: 'session-a',
      runId: 'run-a',
      status: 'idle',
    })

    await h.manager.ensureStarted('session-b', createSeed('session-b'))

    expect(h.manager.snapshot().map((runtime) => runtime.sessionId)).toEqual(['session-a', 'session-b'])
    expect(h.supervisors).toHaveLength(2)
    expect(h.supervisors[0]?.stopped).not.toHaveBeenCalled()
  })
})
