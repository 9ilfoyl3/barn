import { cpus, freemem, loadavg, totalmem } from 'node:os'
import { dirname } from 'node:path'
import type {
  AgentPromptOptions,
  AttachmentDescriptor,
  SessionLiveEvent,
  Task,
  TaskProgressPhase,
  TaskProgressSnapshot,
  TaskResultEnvelope,
  VisibleFileChange,
} from '../../shared/models'
import type { ActionStatus } from '../actions/types'
import type { SessionStore } from '../session/session-store'
import type { ThreadService } from '../threads/thread-service'
import type { TaskService } from './task-service'
import { parseRoutineCardAnswer } from './routine-card'
import { parseFileArtifact, type FileArtifact } from '../artifacts/file-artifacts'
import { assessTaskIntentCompletion } from '../intent/intent-contract'

export interface TaskKeeperOptions {
  maxConcurrent?: number
  /** Resume routine/background cards queued by a previous app process. */
  resumeQueuedRoutineTasks?: boolean
  providerConcurrency?: Record<string, number>
  sessionIdleMs?: number
  memoryPressureRatio?: number
  criticalMemoryRatio?: number
  now?: () => Date
  routerRequestIdForTask?: (taskId: string) => string | undefined
  taskEffectsForTask?: (taskId: string) => TaskEffectSnapshot[]
  getProviderId?: (task: Task) => string | undefined
  resources?: () => TaskKeeperResources
  leaseMs?: number
  leaseOwner?: string
}

export interface TaskKeeperResources {
  freeMemory: number
  totalMemory: number
  processRss: number
  loadAverage: number
  cpuCount: number
}

export interface TaskEffectSnapshot {
  id: string
  status: ActionStatus
  approvalId?: string
  lastError?: string
}

export interface TaskAgent {
  reserveSession(sessionId: string, workingDirectory?: string): Promise<{ runtimeId: string }>
  prompt(
    sessionId: string,
    text: string,
    attachments?: AttachmentDescriptor[],
    workingDirectory?: string,
    visibleText?: string,
    options?: AgentPromptOptions,
  ): Promise<unknown>
  cancel(sessionId: string): Promise<void>
  closeSession?(sessionId: string): Promise<void>
  onLiveEvent(listener: (event: SessionLiveEvent) => void): () => void
}

interface ActiveTask {
  taskId: string
  workerSessionId: string
  runId: string
  cancelRequested: boolean
  startedAt: string
  phase: TaskProgressPhase
  toolName?: string
  sessionKey: string
  runtimeId: string
  providerId?: string
  workspaceKey?: string
  writeWorkspaceKey?: string
}

/** Runs queued Tasks through AgentService and projects run outcomes back into durable Task state. */
export class TaskKeeper {
  private readonly maxConcurrent: number
  private readonly resumeQueuedRoutineTasks: boolean
  private readonly providerConcurrency: Record<string, number>
  private readonly sessionIdleMs: number
  private readonly memoryPressureRatio: number
  private readonly criticalMemoryRatio: number
  private readonly now: () => Date
  private readonly routerRequestIdForTask: (taskId: string) => string | undefined
  private readonly taskEffectsForTask: (taskId: string) => TaskEffectSnapshot[]
  private readonly getProviderId: (task: Task) => string | undefined
  private readonly resources: () => TaskKeeperResources
  private readonly leaseMs: number
  private readonly leaseOwner: string
  private readonly active = new Map<string, ActiveTask>()
  private readonly activeSessions = new Map<string, string>()
  private readonly sessionLastUsed = new Map<string, number>()
  private disposers: Array<() => void> = []
  private scheduled: NodeJS.Immediate | undefined
  private wakeTimer: NodeJS.Timeout | undefined
  private sessionSweepTimer: NodeJS.Timeout | undefined
  private draining = false
  private started = false

  constructor(
    private readonly agent: TaskAgent,
    private readonly tasks: Pick<
      TaskService,
      'get' | 'list' | 'updateStatus' | 'recordResult' | 'recordPendingResult' | 'requestApproval' | 'rescheduleReminder' | 'assignSession' | 'onEvent' | 'reportProgress'
    >,
    private readonly sessions: Pick<SessionStore, 'append' | 'createSession' | 'getSession' | 'read' | 'taskRuns' | 'routines'>,
    options: TaskKeeperOptions = {},
    private readonly threads?: Pick<ThreadService, 'appendMessage'>,
  ) {
    this.maxConcurrent = options.maxConcurrent === undefined ? Number.POSITIVE_INFINITY : Math.max(1, options.maxConcurrent)
    this.resumeQueuedRoutineTasks = options.resumeQueuedRoutineTasks ?? true
    this.providerConcurrency = options.providerConcurrency ?? {}
    this.sessionIdleMs = Math.max(30_000, options.sessionIdleMs ?? 10 * 60_000)
    this.memoryPressureRatio = Math.min(0.45, Math.max(0.02, options.memoryPressureRatio ?? 0.12))
    this.criticalMemoryRatio = Math.min(this.memoryPressureRatio, Math.max(0.01, options.criticalMemoryRatio ?? 0.06))
    this.now = options.now ?? (() => new Date())
    this.routerRequestIdForTask = options.routerRequestIdForTask ?? (() => undefined)
    this.taskEffectsForTask = options.taskEffectsForTask ?? (() => [])
    this.getProviderId = options.getProviderId ?? (() => undefined)
    this.resources = options.resources ?? systemResources
    this.leaseMs = Math.max(5_000, options.leaseMs ?? 120_000)
    this.leaseOwner = options.leaseOwner ?? 'desktop'
  }

  start(): void {
    if (this.started) return
    this.started = true
    if (!this.resumeQueuedRoutineTasks) this.cancelQueuedRoutineTasks()
    this.disposers.push(
      this.tasks.onEvent((event) => {
        if (event.type !== 'task.updated') return
        const task = event.task
        this.reportTaskStatusProgress(task)
        if (task.status === 'queued') {
          if (this.active.has(task.id)) {
            void this.rerouteActive(task.id)
          } else {
            this.schedule()
          }
          return
        }
        if (task.status === 'cancelled') {
          void this.cancelActive(task.id)
          return
        }
        if (task.status === 'waiting' && task.waitingReason === 'approval' && this.active.has(task.id)) {
          // The Worker run continues until it publishes its report. The Task is
          // waiting for a person, not finished, and its result must not claim
          // the external effect succeeded before approval.
          return
        }
        if (task.status === 'waiting' || task.status === 'completed' || task.status === 'failed') {
          this.sessions.taskRuns.finishLatest(task.id, task.status, task.detail)
          this.removeActive(task.id)
          this.schedule()
        }
      }),
      this.agent.onLiveEvent((event) => this.handleRunEvent(event)),
    )
    this.sessionSweepTimer = setInterval(() => void this.reapIdleSessions(), Math.min(60_000, this.sessionIdleMs))
    this.sessionSweepTimer.unref()
    this.schedule()
  }

  /** Nudge the runner after wake, network recovery, or an external lifecycle event. */
  kick(): void {
    this.schedule()
  }

  /** Whether this in-memory runner currently owns a worker for the Task. */
  isActive(taskId: string): boolean {
    return this.active.has(taskId)
  }

  /** A bounded view the guard uses to distinguish a healthy run from an orphaned Task row. */
  activeSnapshot(): Array<{ taskId: string; sessionId: string; runId: string }> {
    return [...this.active.values()].map((active) => ({
      taskId: active.taskId,
      sessionId: active.workerSessionId,
      runId: active.runId,
    }))
  }

  /**
   * Restart a silent Worker in the same Session with a bounded status request.
   * The worker protocol cannot accept a second prompt while a turn is running,
   * so the guard stops the current attempt and records a new one.
   */
  async nudge(taskId: string, text: string): Promise<boolean> {
    const active = this.active.get(taskId)
    if (active === undefined) return false
    const task = this.tasks.list().find((candidate) => candidate.id === taskId)
    if (task === undefined || task.status !== 'running') return false
    this.sessions.taskRuns.setStatus(active.runId, 'cancelled', 'Guard requested a progress check.')
    this.removeActive(taskId)
    try {
      await this.agent.cancel(active.workerSessionId)
    } catch {
      // A worker that already stopped can still be asked for a final result.
    }
    await this.waitForSessionIdle(active.workerSessionId)
    const run = this.sessions.taskRuns.start({
      taskId,
      sessionId: active.workerSessionId,
      leaseOwner: this.leaseOwner,
      leaseMs: this.leaseMs,
      runtimeId: active.runtimeId,
    })
    this.active.set(taskId, {
      taskId,
      workerSessionId: active.workerSessionId,
      runId: run.id,
      cancelRequested: false,
      startedAt: task.startedAt ?? this.now().toISOString(),
      phase: 'starting',
      sessionKey: active.sessionKey,
      runtimeId: active.runtimeId,
      ...(active.providerId === undefined ? {} : { providerId: active.providerId }),
      ...(active.workspaceKey === undefined ? {} : { workspaceKey: active.workspaceKey }),
      ...(active.writeWorkspaceKey === undefined ? {} : { writeWorkspaceKey: active.writeWorkspaceKey }),
    })
    this.activeSessions.set(active.workerSessionId, taskId)
    await this.agent.prompt(
      active.workerSessionId,
      text,
      [],
      task.workingDirectory,
      undefined,
      {
        recordUserMessage: true,
        projectUserMessage: false,
        projectAssistantMessage: false,
        userActorRole: 'router',
        assistantActorRole: 'worker',
        visibleActivity: false,
        visibleMetadata: { taskId, taskGuard: true },
        clientMessageIdPrefix: `task-guard:${taskId}`,
        taskId,
      },
    )
    return true
  }

  private async waitForSessionIdle(sessionId: string, timeoutMs = 5_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (this.sessions.getSession(sessionId).status !== 'running') return
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    throw new Error('The Agent Worker did not stop before the guard could ask for a result')
  }

  /** Stop a silent run and return the Task to Needs you without claiming success or failure. */
  async guardPause(taskId: string, detail: string): Promise<boolean> {
    const active = this.active.get(taskId)
    if (active === undefined) return false
    this.removeActive(taskId)
    try {
      await this.agent.cancel(active.workerSessionId)
    } catch {
      // The guard still records the paused Task even when the worker already stopped.
    }
    const current = this.tasks.list().find((task) => task.id === taskId)
    if (current !== undefined && current.status === 'running') {
      this.tasks.updateStatus(taskId, {
        status: 'waiting',
        waitingReason: 'input',
        detail,
      })
    }
    this.sessions.taskRuns.finishLatest(taskId, 'waiting', detail)
    this.schedule()
    return true
  }

  stop(): void {
    this.started = false
    if (this.scheduled !== undefined) {
      clearImmediate(this.scheduled)
      this.scheduled = undefined
    }
    if (this.wakeTimer !== undefined) {
      clearTimeout(this.wakeTimer)
      this.wakeTimer = undefined
    }
    if (this.sessionSweepTimer !== undefined) {
      clearInterval(this.sessionSweepTimer)
      this.sessionSweepTimer = undefined
    }
    for (const dispose of this.disposers.splice(0)) dispose()
  }

  /**
   * Routine cards are time-sensitive background observations. After a restart,
   * replaying queued cards from the previous process makes the person watch old
   * work arrive one-by-one; discard them and let fresh connector events create
   * new work instead. Normal user Tasks keep their durable resume behavior.
   */
  private cancelQueuedRoutineTasks(): void {
    for (const task of this.tasks.list()) {
      if (task.presentation !== 'routine') continue
      if (task.status !== 'queued' && task.status !== 'running') continue
      this.tasks.updateStatus(task.id, {
        status: 'cancelled',
        detail: 'Skipped stale background work after restart.',
      })
    }
  }

  private schedule(): void {
    if (!this.started || this.draining || this.scheduled !== undefined) return
    if (this.wakeTimer !== undefined) {
      clearTimeout(this.wakeTimer)
      this.wakeTimer = undefined
    }
    if (this.active.size >= this.maxConcurrent) return
    const now = this.now().getTime()
    const queued = this.tasks.list()
      .filter((task) => task.status === 'queued' && !this.active.has(task.id))
      .toSorted(compareQueuedTasks)
    if (queued.length === 0) return
    const scheduled = queued.map((task) => ({
      task,
      dueAt: task.scheduledFor === undefined ? now : new Date(task.scheduledFor).getTime(),
    }))
    const due = scheduled.filter((entry) => !Number.isFinite(entry.dueAt) || entry.dueAt <= now)
    if (due.length === 0) {
      const future = scheduled
        .filter((entry) => Number.isFinite(entry.dueAt) && entry.dueAt > now)
        .toSorted((left, right) => left.dueAt - right.dueAt)[0]
      if (future === undefined) return
      const delay = Math.min(future.dueAt - now, 2_147_483_647)
      this.wakeTimer = setTimeout(() => {
        this.wakeTimer = undefined
        this.schedule()
      }, Math.max(1, delay))
      this.wakeTimer.unref()
      return
    }
    // Provider, workspace, and affinity blocks are released
    // by completion/error events. Scheduling an immediate retry here would busy
    // loop the Host while no Task can start.
    if (!queued.some((task) => task.prompt === undefined) && this.nextRunnableTask() === undefined) return
    this.scheduled = setImmediate(() => {
      this.scheduled = undefined
      void this.drain()
    })
  }

  private async drain(): Promise<void> {
    if (!this.started || this.draining) return
    this.draining = true
    try {
      while (this.started && this.active.size < this.maxConcurrent) {
        const missingPrompt = this.tasks.list().find((candidate) => (
          candidate.status === 'queued' && candidate.prompt === undefined
        ))
        if (missingPrompt !== undefined) {
          this.tasks.updateStatus(missingPrompt.id, {
            status: 'waiting',
            waitingReason: 'input',
            detail: 'Add instructions before this task can run.',
          })
          continue
        }
        const task = this.nextQueuedTask()
        if (task === undefined) return
        let runnable = this.nextRunnableTask()
        if (runnable === undefined) return
        if (this.mustReserveHumanSlot(runnable)) {
          const userTask = this.nextRunnableTask((candidate) => candidate.origin === 'user' && candidate.kind !== 'reminder')
          if (userTask === undefined) return
          runnable = userTask
        }
        await this.launch(runnable)
      }
    } finally {
      this.draining = false
      if (this.started && this.active.size < this.maxConcurrent) this.schedule()
    }
  }

  private nextQueuedTask(filter: (task: Task) => boolean = () => true): Task | undefined {
    const now = this.now().getTime()
    return this.tasks.list()
      .filter((task) => (
        task.status === 'queued'
        && !this.active.has(task.id)
        && (task.scheduledFor === undefined || new Date(task.scheduledFor).getTime() <= now)
        && filter(task)
      ))
      .toSorted(compareQueuedTasks)[0]
  }

  private nextRunnableTask(filter: (task: Task) => boolean = () => true): Task | undefined {
    for (const task of this.tasks.list()
      .filter((candidate) => (
        candidate.status === 'queued'
        && !this.active.has(candidate.id)
        && candidate.prompt !== undefined
        && this.isDue(candidate)
        && filter(candidate)
      ))
      .toSorted(compareQueuedTasks)) {
      const reason = this.blockReason(task)
      if (reason === undefined) return task
    }
    return undefined
  }

  private blockReason(task: Task): string | undefined {
    const session = this.sessionIdentity(task)
    if (this.activeSessions.has(session.sessionId) || this.hasActiveSessionKey(session.sessionKey)) return 'session_busy'

    const providerId = this.getProviderId(task)
    if (providerId !== undefined) {
      const limit = this.providerConcurrency[providerId]
      if (limit !== undefined && limit > 0) {
        const activeForProvider = [...this.active.values()].filter((entry) => entry.providerId === providerId).length
        if (activeForProvider >= limit) return 'provider_busy'
      }
    }

    const workspaceKey = task.workingDirectory
    const writesWorkspace = task.contract?.risk !== undefined && task.contract.risk !== 'none'
    if (workspaceKey !== undefined) {
      const conflict = [...this.active.values()].some((entry) => (
        entry.workspaceKey === workspaceKey
        && (writesWorkspace || entry.writeWorkspaceKey === workspaceKey)
      ))
      if (conflict) return 'workspace_busy'
    }

    return this.resourceBlockReason()
  }

  private resourceBlockReason(): string | undefined {
    const resources = this.resources()
    if (resources.totalMemory <= 0 || resources.freeMemory < 0) return undefined
    // Let the system make progress even from a transient high-pressure snapshot.
    if (this.active.size === 0) return undefined
    const freeRatio = resources.freeMemory / resources.totalMemory
    const processRatio = Math.max(0, resources.processRss) / resources.totalMemory
    const cpuCount = Math.max(1, resources.cpuCount)
    const projectedRss = resources.processRss + this.active.size * 256 * 1024 * 1024
    if (projectedRss > resources.totalMemory * 0.72) return 'memory_critical'
    if (processRatio > 0.5 && this.active.size >= cpuCount) return 'memory_pressure'
    if (freeRatio <= this.criticalMemoryRatio && processRatio > 0.35) return 'memory_critical'
    if (freeRatio < this.memoryPressureRatio && processRatio > 0.3 && this.active.size >= cpuCount) return 'memory_pressure'
    const normalizedLoad = resources.loadAverage / cpuCount
    if (normalizedLoad > 1.5 && this.active.size >= cpuCount * 2) return 'cpu_pressure'
    return undefined
  }

  private sessionIdentity(task: Task): { sessionId: string; sessionKey: string } {
    const affinityTask = task.sessionId === undefined && task.affinityKey !== undefined
      ? this.tasks.list().findLast((candidate) => candidate.affinityKey === task.affinityKey && candidate.sessionId !== undefined)
      : undefined
    const sessionId = task.sessionId ?? affinityTask?.sessionId ?? `new:${task.affinityKey ?? task.id}`
    return {
      sessionId,
      sessionKey: task.affinityKey === undefined ? `session:${sessionId}` : `affinity:${task.affinityKey}`,
    }
  }

  private hasActiveSessionKey(sessionKey: string): boolean {
    return [...this.active.values()].some((entry) => entry.sessionKey === sessionKey)
  }

  private isDue(task: Task): boolean {
    if (task.scheduledFor === undefined) return true
    const dueAt = new Date(task.scheduledFor).getTime()
    return !Number.isFinite(dueAt) || dueAt <= this.now().getTime()
  }

  /** Keep one slot free for user work when automation could otherwise occupy every worker. */
  private mustReserveHumanSlot(task: Task): boolean {
    if (this.maxConcurrent <= 1 || task.origin !== 'automation' || task.kind === 'reminder') return false
    if (this.active.size < this.maxConcurrent - 1) return false
    const now = this.now().getTime()
    return this.tasks.list().some((candidate) => (
      candidate.origin === 'user'
      && candidate.kind !== 'reminder'
      && candidate.status === 'queued'
      && !this.active.has(candidate.id)
      && (candidate.scheduledFor === undefined || new Date(candidate.scheduledFor).getTime() <= now)
    ))
  }

  private async launch(task: Task): Promise<void> {
    if (task.kind === 'reminder') {
      this.tasks.updateStatus(task.id, { status: 'running', detail: 'Delivering reminder.' })
      const routerRequestId = this.routerRequestIdForTask(task.id)
      this.threads?.appendMessage({
        clientMessageId: `task-reminder:${task.id}`,
        role: 'assistant',
        content: reminderDeliveryText(task.visiblePrompt ?? task.title),
        metadata: {
          taskId: task.id,
          routineId: task.id,
          routineDelivery: true,
          routineTitle: task.title,
          routinePrompt: task.visiblePrompt ?? task.title,
          routineRecurrence: task.recurrence ?? 'none',
          ...(routerRequestId === undefined ? {} : { routerRequestId }),
        },
        sourceRefs: [`task:${task.id}`],
      })
      const nextOccurrence = nextReminderOccurrence(task)
      if (nextOccurrence === undefined) {
        this.tasks.updateStatus(task.id, { status: 'completed', detail: '' })
      } else {
        this.tasks.rescheduleReminder(task.id, nextOccurrence)
      }
      this.schedule()
      return
    }
    const identity = this.sessionIdentity(task)
    const existingSessionId = identity.sessionId.startsWith('new:') ? undefined : identity.sessionId
    const workerSession = existingSessionId === undefined
      ? this.sessions.createSession(task.title)
      : this.sessions.getSession(existingSessionId)
    const continued = task.detail === 'New instructions added; task requeued.'
    const providerId = this.getProviderId(task)
    const workspaceKey = task.workingDirectory
    const writeWorkspaceKey = task.contract?.risk !== undefined && task.contract.risk !== 'none'
      ? workspaceKey
      : undefined
    let reservation: { runtimeId: string }
    try {
      reservation = await this.agent.reserveSession(workerSession.id, task.workingDirectory)
    } catch (error) {
      this.recordReservationFailure(task, errorMessage(error))
      return
    }

    const run = this.sessions.taskRuns.start({
      taskId: task.id,
      sessionId: workerSession.id,
      runtimeId: reservation.runtimeId,
      leaseOwner: this.leaseOwner,
      leaseMs: this.leaseMs,
    })
    const active: ActiveTask = {
      taskId: task.id,
      workerSessionId: workerSession.id,
      runId: run.id,
      cancelRequested: false,
      startedAt: task.startedAt ?? this.now().toISOString(),
      phase: 'starting',
      sessionKey: identity.sessionKey,
      runtimeId: reservation.runtimeId,
      ...(providerId === undefined ? {} : { providerId }),
      ...(workspaceKey === undefined ? {} : { workspaceKey }),
      ...(writeWorkspaceKey === undefined ? {} : { writeWorkspaceKey }),
    }
    this.active.set(task.id, active)
    this.activeSessions.set(workerSession.id, task.id)
    this.sessionLastUsed.set(workerSession.id, this.now().getTime())
    try {
      this.tasks.updateStatus(task.id, { status: 'running', detail: 'Task execution started.' })
      this.tasks.assignSession(task.id, workerSession.id)
      this.updateActiveProgress(task.id, 'starting')
      await this.promptWorker(task, workerSession.id, continued)
    } catch (error) {
      this.failActive(task.id, errorMessage(error))
    }
  }

  private recordReservationFailure(task: Task, detail: string): void {
    const result: TaskResultEnvelope = {
      outcome: 'failed',
      summary: detail,
      artifacts: [],
      evidenceRefs: [],
      limitations: [detail],
      externalEffectReceipts: [],
    }
    this.tasks.recordResult(task.id, result)
    this.schedule()
  }

  private handleRunEvent(event: SessionLiveEvent): void {
    const sessionId = event.type === 'session.updated' ? event.session.id : event.sessionId
    this.sessions.taskRuns.heartbeatSession(sessionId, this.leaseMs)
    if (event.type === 'session.updated' && event.session.status === 'failed') {
      const taskId = this.activeSessions.get(event.session.id)
      if (taskId === undefined) return
      this.failActive(taskId, 'The Agent Worker stopped unexpectedly.')
      return
    }
    if (event.type !== 'run.status') {
      if (event.type === 'session.updated') return
      const liveTaskId = this.activeSessions.get(event.sessionId)
      if (liveTaskId === undefined) return
      if (event.type === 'assistant.thinking') this.updateActiveProgress(liveTaskId, 'thinking')
      else if (event.type === 'assistant.delta') this.updateActiveProgress(liveTaskId, 'responding')
      else if (event.type === 'tool.started') this.updateActiveProgress(liveTaskId, 'tool', event.toolName)
      return
    }
    const taskId = this.activeSessions.get(event.sessionId)
    if (taskId === undefined) return
    const active = this.active.get(taskId)
    if (active === undefined) return
    if (event.status === 'running') return

    if (event.status === 'failed') {
      this.failActive(taskId, event.error ?? 'Task execution failed.', active)
      return
    }
    if (event.status === 'cancelled' || active.cancelRequested) {
      this.failActive(taskId, event.error ?? 'Task cancelled.', active, 'cancelled')
      return
    }

    const answer = finalAssistantMessage(this.sessions.read(active.workerSessionId))
    if (answer === undefined) {
      this.failActive(taskId, 'The Agent Worker finished without a final answer.', active)
      return
    }
    this.removeActive(taskId)
    const currentTask = this.tasks.list().find((task) => task.id === taskId)
    const final = currentTask?.presentation === 'routine'
      ? parseRoutineCardAnswer(answer.text)
      : { summary: answer.text }
    const effects = this.taskEffectsForTask(taskId)
    const pendingEffects = effects.filter((effect) => (
      effect.status === 'pending_approval' || effect.status === 'queued' || effect.status === 'running'
    ))
    const failedEffects = effects.filter((effect) => (
      effect.status === 'failed' || effect.status === 'cancelled' || effect.status === 'unknown_effect'
    ))
    const succeededReceipts = effects
      .filter((effect) => effect.status === 'succeeded')
      .map((effect) => `action:${effect.id}:succeeded`)
    const pendingApproval = pendingEffects.find((effect) => effect.status === 'pending_approval' && effect.approvalId !== undefined)
    const fileArtifacts = fileArtifactsForSession(this.sessions, active.workerSessionId)
    const intentCompletion = currentTask === undefined
      ? { required: false, satisfied: true, paths: [] }
      : assessTaskIntentCompletion(currentTask, fileArtifacts)
    const intentFailure = intentCompletion.required && !intentCompletion.satisfied
      ? 'The requested in-place file edit was not completed. Barn did not accept a generated copy as the deliverable.'
      : undefined
    this.sessions.taskRuns.setStatus(
      active.runId,
      intentFailure !== undefined ? 'failed' : pendingEffects.length > 0 ? 'waiting' : 'completed',
    )
    const result: TaskResultEnvelope = {
      outcome: intentFailure !== undefined
        ? 'failed'
        : pendingEffects.length > 0
          ? 'needs_review'
          : failedEffects.length > 0
            ? failedEffects.some((effect) => effect.status === 'unknown_effect') ? 'needs_review' : 'failed'
            : 'completed',
      summary: intentFailure === undefined
        ? final.summary || answer.text
        : `${final.summary || answer.text}

${intentFailure}`,
      artifacts: taskArtifacts(currentTask, fileArtifacts),
      evidenceRefs: [`session:${active.workerSessionId}:event:${answer.eventId}`],
      limitations: [
        ...failedEffects.flatMap((effect): string[] => effect.lastError === undefined ? [] : [effect.lastError]),
        ...(intentFailure === undefined ? [] : [intentFailure]),
      ],
      externalEffectReceipts: [
        ...new Set([
          ...succeededReceipts,
          ...failedEffects.map((effect) => `action:${effect.id}:${effect.status}`),
        ]),
      ],
      ...('routine' in final && final.routine !== undefined ? { routine: final.routine } : {}),
    }
    if (pendingEffects.length > 0) {
      if (currentTask?.status !== 'waiting' || currentTask.waitingReason !== 'approval') {
        if (currentTask !== undefined && pendingApproval?.approvalId !== undefined) {
          this.tasks.requestApproval(taskId, pendingApproval.approvalId, 'Waiting for a person to approve an external action.')
        } else {
          this.tasks.updateStatus(taskId, {
            status: 'waiting',
            waitingReason: 'review',
            detail: 'Waiting for an external action to finish.',
          })
        }
      }
      this.tasks.recordPendingResult(taskId, result)
    } else {
      this.tasks.recordResult(taskId, result)
    }
    const routineTask = currentTask?.presentation === 'routine' ? this.tasks.get(taskId) : undefined
    if (routineTask !== undefined) {
      this.sessions.routines.record(routineTask, result)
    } else {
      this.recordResultForRouter(active.workerSessionId, taskId, result)
      void this.projectTaskResult(taskId, active.workerSessionId, result, answer.eventId, pendingEffects.length > 0)
    }
    this.schedule()
  }

  private failActive(
    taskId: string,
    detail: string,
    active = this.active.get(taskId),
    status: 'failed' | 'cancelled' = 'failed',
  ): void {
    if (active === undefined) return
    this.removeActive(taskId)
    this.sessions.taskRuns.setStatus(active.runId, status === 'cancelled' ? 'cancelled' : 'failed', detail)
    void this.agent.cancel(active.workerSessionId).catch(() => {})
    const current = this.tasks.list().find((task) => task.id === taskId)
    if (current === undefined || current.status === 'completed' || current.status === 'failed' || current.status === 'cancelled') return
    const result: TaskResultEnvelope = {
      outcome: status === 'cancelled' ? 'cancelled' : 'failed',
      summary: detail,
      artifacts: [],
      evidenceRefs: [`session:${active.workerSessionId}`],
      limitations: [detail],
      externalEffectReceipts: [],
    }
    this.tasks.recordResult(taskId, result)
    if (current.presentation === 'routine') {
      this.sessions.routines.record(current, result)
    } else {
      this.recordResultForRouter(active.workerSessionId, taskId, result)
      if (status === 'failed') void this.projectTaskResult(taskId, active.workerSessionId, result)
    }
    this.schedule()
  }

  private async promptWorker(task: Task, sessionId: string, continued: boolean): Promise<void> {
    await this.agent.prompt(
      sessionId,
      continued ? task.visiblePrompt ?? task.prompt! : task.prompt!,
      task.attachments ?? [],
      task.workingDirectory,
      task.visiblePrompt,
      {
        recordUserMessage: !continued,
        projectUserMessage: false,
        projectAssistantMessage: false,
        ...(continued ? {} : { userActorRole: 'router' as const }),
        assistantActorRole: 'worker',
        visibleActivity: false,
        visibleMetadata: { taskId: task.id },
        clientMessageIdPrefix: `task-assistant:${task.id}`,
        taskId: task.id,
      },
    )
  }

  private recordResultForRouter(
    sessionId: string,
    taskId: string,
    result: TaskResultEnvelope,
  ): void {
    try {
      this.sessions.append(sessionId, [{
        type: 'task.result',
        data: { taskId, result },
        actor: { kind: 'agent', id: 'router' },
      }])
    } catch {
      // The durable Task result remains authoritative even if its coordination context cannot be appended.
    }
  }

  private async projectTaskResult(
    taskId: string,
    sessionId: string,
    result: TaskResultEnvelope,
    sessionEventId?: string,
    pendingEffect = false,
  ): Promise<void> {
    const task = this.tasks.list().find((candidate) => candidate.id === taskId)
    if (task === undefined || result.summary.trim().length === 0) return
    const routerRequestId = this.routerRequestIdForTask(taskId)
    const fileArtifacts = fileArtifactsForSession(this.sessions, sessionId)
    const fileChanges = fileChangesForSession(this.sessions, sessionId)
    const primaryFileArtifact = fileArtifacts.at(-1)
    const resultCard = primaryFileArtifact === undefined
      ? undefined
      : {
          version: 1 as const,
          kind: 'file' as const,
          title: primaryFileArtifact.title,
          description: primaryFileArtifact.action === 'updated'
            ? 'Updated the original file.'
            : 'Created the requested file.',
          meta: dirname(primaryFileArtifact.path),
          filePath: primaryFileArtifact.path,
          fileAction: primaryFileArtifact.action,
        }
    this.threads?.appendMessage({
      clientMessageId: `task-result:${taskId}:${sessionEventId ?? result.outcome}`,
      role: 'assistant',
      content: result.summary,
      metadata: {
        taskId,
        taskRefs: [{ taskId, title: task.title, role: 'result' }],
        sessionId,
        taskResult: true,
        taskOutcome: result.outcome,
        ...(fileChanges.length === 0 ? {} : { fileChanges }),
        ...(resultCard === undefined ? {} : { resultCard }),
        ...(pendingEffect ? { taskPendingEffect: true } : {}),
        ...(sessionEventId === undefined ? {} : { sessionEventId }),
        ...(routerRequestId === undefined ? {} : { routerRequestId }),
      },
      sourceRefs: [
        `task:${taskId}`,
        `session:${sessionId}`,
        ...result.evidenceRefs,
        ...(routerRequestId === undefined ? [] : [`router:${routerRequestId}`]),
      ],
    })
  }

  private async rerouteActive(taskId: string): Promise<void> {
    const active = this.active.get(taskId)
    if (active === undefined) return
    active.cancelRequested = true
    this.removeActive(taskId)
    this.sessions.taskRuns.setStatus(active.runId, 'cancelled', 'Task requeued with new instructions.')
    try {
      await this.agent.cancel(active.workerSessionId)
    } catch {
      // The Task is already requeued; an already stopped participant needs no further action.
    } finally {
      this.schedule()
    }
  }

  private async cancelActive(taskId: string): Promise<void> {
    const active = this.active.get(taskId)
    if (active === undefined) return
    active.cancelRequested = true
    this.sessions.taskRuns.setStatus(active.runId, 'cancelled', 'Task cancelled.')
    try {
      await this.agent.cancel(active.workerSessionId)
    } catch {
      this.removeActive(taskId)
      this.schedule()
    }
  }

  private reportTaskStatusProgress(task: Task): void {
    if (task.kind === 'reminder' || task.presentation === 'routine') return
    this.tasks.reportProgress({
      taskId: task.id,
      status: task.status,
      phase: progressPhaseForStatus(task),
      ...(task.detail === undefined ? {} : { detail: task.detail }),
      ...(task.startedAt === undefined ? {} : { startedAt: task.startedAt }),
      updatedAt: this.now().toISOString(),
    })
  }

  private updateActiveProgress(taskId: string, phase: TaskProgressPhase, toolName?: string): void {
    const active = this.active.get(taskId)
    if (active === undefined) return
    if (active.phase === phase && active.toolName === toolName) return
    active.phase = phase
    if (toolName === undefined) delete active.toolName
    else active.toolName = toolName
    const task = this.tasks.get(taskId)
    const progress: TaskProgressSnapshot = {
      taskId,
      status: task.status,
      phase,
      ...(toolName === undefined ? {} : { toolName }),
      ...(task.detail === undefined ? {} : { detail: task.detail }),
      startedAt: task.startedAt ?? active.startedAt,
      updatedAt: this.now().toISOString(),
    }
    this.tasks.reportProgress(progress)
  }

  private removeActive(taskId: string): void {
    const active = this.active.get(taskId)
    if (active === undefined) return
    this.active.delete(taskId)
    this.sessionLastUsed.set(active.workerSessionId, this.now().getTime())
    if (this.activeSessions.get(active.workerSessionId) === taskId) {
      this.activeSessions.delete(active.workerSessionId)
    }
  }

  /** Close idle runtime Sessions while their durable transcript remains in SessionStore. */
  async reapIdleSessions(): Promise<number> {
    if (this.agent.closeSession === undefined) return 0
    const cutoff = this.now().getTime() - this.sessionIdleMs
    let closed = 0
    for (const [sessionId, lastUsed] of this.sessionLastUsed) {
      if (lastUsed > cutoff || this.activeSessions.has(sessionId)) continue
      try {
        await this.agent.closeSession(sessionId)
        this.sessionLastUsed.delete(sessionId)
        closed++
      } catch {
        // A closing runtime retries on the next sweep.
      }
    }
    return closed
  }
}

function taskArtifacts(task: Task | undefined, fileArtifacts: readonly FileArtifact[] = []): string[] {
  const artifacts = fileArtifacts.map((artifact) => `file:${artifact.path}`)
  if (task?.workingDirectory === undefined) return artifacts
  return [`workspace:${task.workingDirectory}`, ...artifacts]
}

const MAX_PROJECTED_DIFF_LINES = 600

export function fileChangesForSession(
  sessions: Pick<SessionStore, 'read'>,
  sessionId: string,
): VisibleFileChange[] {
  const byPath = new Map<string, VisibleFileChange>()
  for (const event of sessions.read(sessionId)) {
    if (event.type !== 'agent.message' || !isRecord(event.data) || !isRecord(event.data.message)) continue
    const message = event.data.message
    if (message.role !== 'toolResult' || !isRecord(message.details)) continue
    const changes = message.details.changes
    if (!Array.isArray(changes)) continue
    for (const entry of changes) {
      if (!isRecord(entry) || typeof entry.path !== 'string') continue
      const displayPath = typeof entry.displayPath === 'string' ? entry.displayPath : entry.path
      const lines = visibleDiffLines(entry.lines)
      const current = byPath.get(entry.path)
      if (current === undefined) {
        byPath.set(entry.path, {
          path: entry.path,
          displayPath,
          additions: nonNegativeNumber(entry.additions),
          deletions: nonNegativeNumber(entry.deletions),
          lines: lines.slice(0, MAX_PROJECTED_DIFF_LINES),
          changeIds: typeof entry.changeId === 'string' ? [entry.changeId] : [],
        })
        continue
      }
      current.additions += nonNegativeNumber(entry.additions)
      current.deletions += nonNegativeNumber(entry.deletions)
      if (current.lines.length > 0 && lines.length > 0) current.lines.push({ text: '⋯', tone: 'context' })
      const remaining = MAX_PROJECTED_DIFF_LINES - current.lines.length
      if (remaining > 0) current.lines.push(...lines.slice(0, remaining))
      if (typeof entry.changeId === 'string') current.changeIds.push(entry.changeId)
    }
  }
  return [...byPath.values()]
}

function visibleDiffLines(value: unknown): VisibleFileChange['lines'] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry): VisibleFileChange['lines'] => {
    if (!isRecord(entry) || typeof entry.text !== 'string') return []
    return [{
      text: entry.text,
      tone: entry.tone === 'add' || entry.tone === 'del' ? entry.tone : 'context',
    }]
  })
}

function nonNegativeNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
}

export function fileArtifactsForSession(
  sessions: Pick<SessionStore, 'read'>,
  sessionId: string,
): FileArtifact[] {
  const byPath = new Map<string, FileArtifact>()
  for (const event of sessions.read(sessionId)) {
    if (event.type !== 'tool.artifact') continue
    const artifact = parseFileArtifact(event.data)
    if (artifact !== undefined) byPath.set(artifact.path, artifact)
  }
  return [...byPath.values()]
}

function progressPhaseForStatus(task: Task): TaskProgressPhase {
  if (task.status === 'queued' || task.status === 'proposed') return 'queued'
  if (task.status === 'running') return 'starting'
  if (task.status === 'waiting') return 'waiting'
  if (task.status === 'completed') return 'completed'
  if (task.status === 'failed') return 'failed'
  return 'cancelled'
}

function finalAssistantMessage(
  events: ReturnType<SessionStore['read']>,
): { eventId: string; text: string } | undefined {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event?.type !== 'agent.message' || !isRecord(event.data) || !isRecord(event.data.message)) continue
    if (event.data.message.role !== 'assistant') continue
    if (event.data.actorRole !== 'worker') continue
    const text = agentMessageText(event.data.message.content).trim()
    if (text.length > 0) return { eventId: event.eventId, text }
  }
  return undefined
}

function agentMessageText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.flatMap((part): string[] => (
    isRecord(part) && part.type === 'text' && typeof part.text === 'string' ? [part.text] : []
  )).join('\n')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nextReminderOccurrence(task: Task): string | undefined {
  if ((task.recurrence ?? 'none') === 'none' || task.scheduledFor === undefined) return undefined
  const previous = new Date(task.scheduledFor)
  if (Number.isNaN(previous.getTime())) return undefined
  const days = task.recurrence === 'weekly' ? 7 : 1
  let next = new Date(previous.getTime() + days * 24 * 60 * 60 * 1_000)
  if (task.recurrence === 'weekdays') {
    while (isWeekend(next, task.timezone)) next = new Date(next.getTime() + 24 * 60 * 60 * 1_000)
  }
  return next.toISOString()
}

function isWeekend(date: Date, timezone: string | undefined): boolean {
  const weekday = new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    ...(timezone === undefined ? {} : { timeZone: timezone }),
  }).format(date)
  return weekday === 'Sat' || weekday === 'Sun'
}

function reminderDeliveryText(text: string): string {
  if (!/[\u3400-\u9fff]/u.test(text)) return `Reminder: ${text}`
  return `提醒：${text.replace(/^提醒我(?:要|去)?\s*/u, '').trim()}`
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function systemResources(): TaskKeeperResources {
  const load = loadavg()[0] ?? 0
  return {
    freeMemory: freemem(),
    totalMemory: totalmem(),
    processRss: process.memoryUsage().rss,
    loadAverage: load,
    cpuCount: cpus().length,
  }
}


/** User work outranks reminders, which outrank automation. Stable within each lane by schedule and age. */
function compareQueuedTasks(left: Task, right: Task): number {
  const rankDelta = queueLane(left) - queueLane(right)
  if (rankDelta !== 0) return rankDelta
  const leftAt = left.scheduledFor ?? left.createdAt
  const rightAt = right.scheduledFor ?? right.createdAt
  return leftAt.localeCompare(rightAt)
}

function queueLane(task: Task): number {
  return task.origin === 'user' && task.kind !== 'reminder' ? 0 : task.kind === 'reminder' ? 1 : 2
}
