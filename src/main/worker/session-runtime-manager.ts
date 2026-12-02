import { randomUUID } from 'node:crypto'
import type {
  HostToWorkerMessage,
  WorkerSessionSeed,
  WorkerToHostMessage,
} from '../../shared/agent-protocol'
import type {
  SessionRuntimeLiveEvent,
  SessionRuntimeSnapshot,
  SessionRuntimeState,
} from '../../shared/models'
import type {
  WorkerSupervisorStatus,
} from './worker-supervisor'

/** The subset of WorkerSupervisor owned by one isolated Session runtime. */
export interface SessionRuntimeSupervisor {
  start(): Promise<void>
  openSession(session: WorkerSessionSeed): Promise<void>
  prompt(sessionId: string, text: string): Promise<void>
  cancel(sessionId: string): Promise<void>
  closeSession(sessionId: string): Promise<void>
  post(message: HostToWorkerMessage): void
  stop(): Promise<void>
  onMessage(listener: (message: WorkerToHostMessage) => void): () => void
  onStatus(listener: (status: WorkerSupervisorStatus) => void): () => void
}

/** Stable interface used by AgentService and TaskKeeper for runtime routing. */
export interface SessionRuntimeController {
  ensureStarted(sessionId: string, seed: WorkerSessionSeed): Promise<SessionRuntimeSnapshot>
  prompt(sessionId: string, text: string): Promise<void>
  cancel(sessionId: string): Promise<void>
  post(sessionId: string, message: HostToWorkerMessage): void
  closeSession(sessionId: string): Promise<void>
  killSession(sessionId: string, expected?: boolean): Promise<void>
  prewarm?(count: number): Promise<void>
  drainRuntime?(runtimeId: string): Promise<void>
  shutdown?(graceMs: number): Promise<void>
  snapshot(): SessionRuntimeSnapshot[]
  onEvent(listener: (event: SessionRuntimeLiveEvent) => void): () => void
  onMessage(listener: (event: SessionRuntimeMessageEvent) => void): () => void
  stop(): Promise<void>
}

export interface SessionRuntimeManagerOptions {
  createSupervisor(runtimeId: string): SessionRuntimeSupervisor
  now?: () => Date
  idleMs?: number
  closeTimeoutMs?: number
}

export interface SessionRuntimeMessageEvent {
  runtimeId: string
  sessionId: string
  message: WorkerToHostMessage
}

interface RuntimeEntry {
  runtimeId: string
  sessionId: string
  supervisor: SessionRuntimeSupervisor
  snapshot: SessionRuntimeSnapshot
  startPromise: Promise<SessionRuntimeSnapshot> | undefined
  disposers: Array<() => void>
  idleTimer: NodeJS.Timeout | undefined
  finalizing: boolean
  warm: boolean
  draining: boolean
  drainResolve: (() => void) | undefined
}

/**
 * Owns exactly one utility process per active Session. TaskKeeper decides which
 * Session may run; this manager only starts, routes to, and terminates its runtime.
 */
export class SessionRuntimeManager implements SessionRuntimeController {
  private readonly runtimes = new Map<string, RuntimeEntry>()
  private readonly warmRuntimes = new Map<string, RuntimeEntry>()
  private readonly liveListeners = new Set<(event: SessionRuntimeLiveEvent) => void>()
  private readonly messageListeners = new Set<(event: SessionRuntimeMessageEvent) => void>()
  private readonly now: () => Date
  private readonly idleMs: number | undefined
  private readonly closeTimeoutMs: number
  private stopping = false

  constructor(private readonly options: SessionRuntimeManagerOptions) {
    this.now = options.now ?? (() => new Date())
    this.idleMs = options.idleMs === undefined ? undefined : Math.max(1_000, options.idleMs)
    this.closeTimeoutMs = Math.max(500, options.closeTimeoutMs ?? 5_000)
  }

  async ensureStarted(sessionId: string, seed: WorkerSessionSeed): Promise<SessionRuntimeSnapshot> {
    if (this.stopping) throw new Error('Session runtime manager is stopping')
    if (seed.sessionId !== sessionId) throw new Error('Runtime seed Session does not match its owner')
    const existing = this.runtimes.get(sessionId)
    if (existing !== undefined) {
      if (existing.draining) throw new Error(`Session runtime is draining: ${sessionId}`)
      this.touch(existing)
      if (existing.startPromise !== undefined) return existing.startPromise
      return { ...existing.snapshot }
    }

    const warm = this.takeWarmRuntime()
    if (warm !== undefined) return this.claimWarmRuntime(warm, seed)

    const runtimeId = runtimeIdForSession(sessionId)
    const entry = this.createEntry(runtimeId, sessionId, false)
    this.runtimes.set(sessionId, entry)
    this.subscribeEntry(entry)
    entry.startPromise = this.startEntry(entry, seed)
    return entry.startPromise
  }

  /**
   * Start bounded, unassigned worker processes so the next admitted Session can
   * skip process startup. Each warm runtime can be claimed once.
   */
  async prewarm(count: number): Promise<void> {
    if (this.stopping) throw new Error('Session runtime manager is stopping')
    const createCount = Math.max(0, Math.floor(count))
    const entries: RuntimeEntry[] = []
    for (let index = 0; index < createCount; index += 1) {
      const runtimeId = `runtime:warm:${randomUUID()}`
      const entry = this.createEntry(runtimeId, `warm:${randomUUID()}`, true)
      this.warmRuntimes.set(runtimeId, entry)
      this.subscribeEntry(entry)
      entry.startPromise = this.startEntry(entry)
      entries.push(entry)
    }
    await Promise.all(entries.map((entry) => entry.startPromise!))
  }

  prewarmedCount(): number {
    return this.warmRuntimes.size
  }

  /** Stop accepting new turns, let the current turn finish, then close one runtime. */
  async drainRuntime(runtimeId: string): Promise<void> {
    const entry = this.findRuntime(runtimeId)
    if (entry === undefined) return
    entry.draining = true
    this.clearIdleTimer(entry)
    if (entry.warm) {
      this.warmRuntimes.delete(entry.runtimeId)
      await entry.supervisor.stop().catch(() => undefined)
      this.finalize(entry, 0, true, 'closed')
      return
    }
    if (entry.startPromise !== undefined) {
      await entry.startPromise.catch(() => undefined)
    }
    if (entry.finalizing) return
    if (entry.snapshot.state === 'running') await this.waitForDrain(entry)
    if (!entry.finalizing) await this.closeSession(entry.sessionId)
  }

  async prompt(sessionId: string, text: string): Promise<void> {
    const entry = this.requireRuntime(sessionId)
    if (entry.draining) throw new Error(`Session runtime is draining: ${sessionId}`)
    this.clearIdleTimer(entry)
    this.setSnapshot(entry, { state: 'running' })
    try {
      await entry.supervisor.prompt(sessionId, text)
    } catch (error) {
      if (!entry.finalizing) {
        this.setSnapshot(entry, {
          state: 'ready',
          lastError: errorMessage(error),
        })
      }
      throw error
    }
  }

  async cancel(sessionId: string): Promise<void> {
    const entry = this.requireRuntime(sessionId)
    await withTimeout(entry.supervisor.cancel(sessionId), this.closeTimeoutMs)
  }

  post(sessionId: string, message: HostToWorkerMessage): void {
    this.requireRuntime(sessionId).supervisor.post(message)
  }

  async closeSession(sessionId: string): Promise<void> {
    const entry = this.runtimes.get(sessionId)
    if (entry === undefined) return
    entry.draining = true
    this.clearIdleTimer(entry)
    entry.snapshot = { ...entry.snapshot, state: 'closing', lastUsedAt: this.now().toISOString() }
    this.emit({ type: 'runtime.updated', runtime: { ...entry.snapshot } })
    try {
      await withTimeout(entry.supervisor.closeSession(sessionId), this.closeTimeoutMs)
    } catch {
      // A runtime that already exited still needs deterministic local cleanup.
    } finally {
      await entry.supervisor.stop().catch(() => undefined)
      this.finalize(entry, 0, true, 'closed')
    }
  }

  /** Kill one runtime without touching any other Session process. */
  async killSession(sessionId: string, expected = false): Promise<void> {
    const entry = this.runtimes.get(sessionId)
    if (entry === undefined) return
    await entry.supervisor.stop().catch(() => undefined)
    this.finalize(entry, null, expected, expected ? 'closed' : 'crashed')
  }

  snapshot(): SessionRuntimeSnapshot[] {
    return [...this.runtimes.values()]
      .map((entry) => ({ ...entry.snapshot }))
      .toSorted((left, right) => left.startedAt.localeCompare(right.startedAt))
  }

  onEvent(listener: (event: SessionRuntimeLiveEvent) => void): () => void {
    this.liveListeners.add(listener)
    return () => this.liveListeners.delete(listener)
  }

  onMessage(listener: (event: SessionRuntimeMessageEvent) => void): () => void {
    this.messageListeners.add(listener)
    return () => this.messageListeners.delete(listener)
  }

  /**
   * Application shutdown: stop admission at the caller, let active turns settle
   * within a bounded grace window, close idle runtimes, then kill the remainder.
   */
  async shutdown(graceMs: number): Promise<void> {
    if (this.stopping) return
    this.stopping = true
    const warm = [...this.warmRuntimes.values()].map(async (entry) => {
      await entry.supervisor.stop().catch(() => undefined)
      this.finalize(entry, 0, true, 'closed')
    })
    const assigned = [...this.runtimes.values()].map(async (entry) => {
      entry.draining = true
      this.clearIdleTimer(entry)
      if (entry.startPromise !== undefined) await entry.startPromise.catch(() => undefined)
      if (entry.finalizing) return
      if (entry.snapshot.state === 'running') await this.waitForDrain(entry, graceMs)
      if (entry.finalizing) return
      if (entry.snapshot.state === 'running') {
        await entry.supervisor.stop().catch(() => undefined)
        this.finalize(entry, null, true, 'closed')
        return
      }
      await this.closeSession(entry.sessionId)
    })
    await Promise.all([...warm, ...assigned])
    this.stopping = false
  }

  async stop(): Promise<void> {
    if (this.stopping) return
    this.stopping = true
    const sessions = [...this.runtimes.keys()].map((sessionId) => this.killSession(sessionId, true))
    const warm = [...this.warmRuntimes.values()].map(async (entry) => {
      await entry.supervisor.stop().catch(() => undefined)
      this.finalize(entry, 0, true, 'closed')
    })
    await Promise.all([...sessions, ...warm])
    this.stopping = false
  }

  private createEntry(runtimeId: string, sessionId: string, warm: boolean): RuntimeEntry {
    const timestamp = this.now().toISOString()
    return {
      runtimeId,
      sessionId,
      supervisor: this.options.createSupervisor(runtimeId),
      snapshot: {
        runtimeId,
        sessionId,
        state: 'starting',
        startedAt: timestamp,
        lastUsedAt: timestamp,
        restartCount: 0,
      },
      startPromise: undefined,
      disposers: [],
      idleTimer: undefined,
      finalizing: false,
      warm,
      draining: false,
      drainResolve: undefined,
    }
  }

  private subscribeEntry(entry: RuntimeEntry): void {
    entry.disposers.push(entry.supervisor.onMessage((message) => this.handleMessage(entry, message)))
    entry.disposers.push(entry.supervisor.onStatus((status) => this.handleStatus(entry, status)))
  }

  private takeWarmRuntime(): RuntimeEntry | undefined {
    const entry = [...this.warmRuntimes.values()].find((candidate) => !candidate.finalizing && !candidate.draining)
    if (entry === undefined) return undefined
    this.warmRuntimes.delete(entry.runtimeId)
    return entry
  }

  private async claimWarmRuntime(
    entry: RuntimeEntry,
    seed: WorkerSessionSeed,
  ): Promise<SessionRuntimeSnapshot> {
    await entry.startPromise
    if (entry.finalizing) throw new Error('Prewarmed Session runtime exited before it could be claimed')
    entry.warm = false
    entry.sessionId = seed.sessionId
    entry.snapshot = {
      ...entry.snapshot,
      sessionId: seed.sessionId,
      state: 'starting',
      lastUsedAt: this.now().toISOString(),
    }
    this.runtimes.set(seed.sessionId, entry)
    entry.startPromise = this.openClaimedEntry(entry, seed)
    return entry.startPromise
  }

  private async openClaimedEntry(entry: RuntimeEntry, seed: WorkerSessionSeed): Promise<SessionRuntimeSnapshot> {
    try {
      await entry.supervisor.openSession(seed)
      if (entry.finalizing) throw new Error('Session runtime exited while opening its Session')
      entry.startPromise = undefined
      this.setSnapshot(entry, { state: 'ready' })
      return { ...entry.snapshot }
    } catch (error) {
      if (!entry.finalizing) this.finalize(entry, null, false, 'crashed', errorMessage(error))
      throw error
    }
  }

  private async startEntry(
    entry: RuntimeEntry,
    seed?: WorkerSessionSeed,
  ): Promise<SessionRuntimeSnapshot> {
    try {
      await entry.supervisor.start()
      if (seed !== undefined) await entry.supervisor.openSession(seed)
      if (entry.finalizing) throw new Error('Session runtime exited while starting')
      entry.startPromise = undefined
      this.setSnapshot(entry, { state: 'ready' })
      return { ...entry.snapshot }
    } catch (error) {
      if (!entry.finalizing) this.finalize(entry, null, false, 'crashed', errorMessage(error))
      throw error
    }
  }

  private handleMessage(entry: RuntimeEntry, message: WorkerToHostMessage): void {
    if (entry.finalizing) return
    this.touch(entry)
    if (message.type === 'run.status') {
      if (message.status === 'running') {
        this.setSnapshot(entry, { state: 'running' })
      } else {
        this.setSnapshot(entry, {
          state: 'idle',
          ...(message.error === undefined ? {} : { lastError: message.error }),
        })
        this.resolveDrain(entry)
        this.scheduleIdleClose(entry)
      }
    }
    for (const listener of this.messageListeners) {
      listener({ runtimeId: entry.runtimeId, sessionId: entry.sessionId, message })
    }
  }

  private handleStatus(entry: RuntimeEntry, status: WorkerSupervisorStatus): void {
    if (entry.finalizing) return
    if (status.state === 'starting') {
      this.setSnapshot(entry, { state: 'starting' })
      return
    }
    if (status.state === 'ready') {
      this.setSnapshot(entry, { state: 'ready' })
      return
    }
    if (status.state === 'crashed') {
      entry.snapshot = {
        ...entry.snapshot,
        state: 'crashed',
        lastUsedAt: this.now().toISOString(),
        lastError: status.error,
      }
      this.emit({ type: 'runtime.updated', runtime: { ...entry.snapshot } })
      this.finalize(entry, null, false, 'crashed', status.error)
    }
  }

  private scheduleIdleClose(entry: RuntimeEntry): void {
    if (this.idleMs === undefined || entry.finalizing) return
    this.clearIdleTimer(entry)
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = undefined
      if (entry.finalizing || entry.snapshot.state === 'running') return
      void this.closeSession(entry.sessionId)
    }, this.idleMs)
    entry.idleTimer.unref()
  }

  private clearIdleTimer(entry: RuntimeEntry): void {
    if (entry.idleTimer === undefined) return
    clearTimeout(entry.idleTimer)
    entry.idleTimer = undefined
  }

  private touch(entry: RuntimeEntry): void {
    entry.snapshot = { ...entry.snapshot, lastUsedAt: this.now().toISOString() }
  }

  private setSnapshot(
    entry: RuntimeEntry,
    update: Partial<Pick<SessionRuntimeSnapshot, 'state' | 'lastError'>>,
  ): void {
    if (entry.finalizing) return
    const state: SessionRuntimeState = update.state ?? entry.snapshot.state
    const next: SessionRuntimeSnapshot = {
      ...entry.snapshot,
      ...update,
      state,
      lastUsedAt: this.now().toISOString(),
    }
    if (update.lastError === undefined) delete next.lastError
    entry.snapshot = next
    this.emit({ type: 'runtime.updated', runtime: { ...next } })
  }

  private finalize(
    entry: RuntimeEntry,
    code: number | null,
    expected: boolean,
    state: 'closed' | 'crashed',
    lastError?: string,
  ): void {
    if (entry.finalizing) return
    entry.finalizing = true
    this.clearIdleTimer(entry)
    this.resolveDrain(entry)
    if (this.runtimes.get(entry.sessionId) === entry) this.runtimes.delete(entry.sessionId)
    if (this.warmRuntimes.get(entry.runtimeId) === entry) this.warmRuntimes.delete(entry.runtimeId)
    entry.snapshot = {
      ...entry.snapshot,
      state,
      lastUsedAt: this.now().toISOString(),
      ...(lastError === undefined ? {} : { lastError }),
    }
    for (const dispose of entry.disposers.splice(0)) dispose()
    this.emit({ type: 'runtime.updated', runtime: { ...entry.snapshot } })
    this.emit({
      type: 'runtime.exited',
      runtimeId: entry.runtimeId,
      sessionId: entry.sessionId,
      code,
      expected,
    })
  }

  private findRuntime(runtimeId: string): RuntimeEntry | undefined {
    return [...this.runtimes.values(), ...this.warmRuntimes.values()]
      .find((entry) => entry.runtimeId === runtimeId)
  }

  private async waitForDrain(entry: RuntimeEntry, timeoutMs?: number): Promise<void> {
    const settled = new Promise<void>((resolve) => { entry.drainResolve = resolve })
    if (timeoutMs === undefined) {
      await settled
      return
    }
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      settled,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, Math.max(0, timeoutMs))
        timer.unref()
      }),
    ])
    if (timer !== undefined) clearTimeout(timer)
  }

  private resolveDrain(entry: RuntimeEntry): void {
    const resolve = entry.drainResolve
    entry.drainResolve = undefined
    resolve?.()
  }

  private requireRuntime(sessionId: string): RuntimeEntry {
    const entry = this.runtimes.get(sessionId)
    if (entry === undefined) throw new Error(`Session runtime is not started: ${sessionId}`)
    return entry
  }

  private emit(event: SessionRuntimeLiveEvent): void {
    for (const listener of this.liveListeners) listener(event)
  }
}

export function runtimeIdForSession(sessionId: string): string {
  return `runtime:${sessionId}`
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Session runtime close timed out')), timeoutMs)
    timer.unref()
    promise.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
