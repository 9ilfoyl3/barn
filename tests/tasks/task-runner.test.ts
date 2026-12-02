import { randomBytes } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { SessionLiveEvent, Task } from '../../src/shared/models'
import { AesGcmEventCipher } from '../../src/main/session/event-cipher'
import { SessionStore } from '../../src/main/session/session-store'
import { TaskRunner, type TaskEffectSnapshot } from '../../src/main/tasks/task-runner'
import { TaskService } from '../../src/main/tasks/task-service'
import { ThreadService } from '../../src/main/threads/thread-service'

class FakeAgent {
  readonly reserveSession = vi.fn(async (sessionId: string) => ({ runtimeId: `runtime:${sessionId}` }))
  readonly prompt = vi.fn(async (_sessionId: string, _text: string) => {})
  readonly cancel = vi.fn(async (_sessionId: string) => {})
  readonly closeSession = vi.fn(async (_sessionId: string) => {})
  private readonly listeners = new Set<(event: SessionLiveEvent) => void>()

  onLiveEvent(listener: (event: SessionLiveEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  emit(event: SessionLiveEvent): void {
    for (const listener of this.listeners) listener(event)
  }
}

async function harness(maxConcurrent: number | null = 1, options: {
  now?: () => Date
  threads?: ThreadService
  withThreads?: boolean
  taskEffectsForTask?: (taskId: string) => TaskEffectSnapshot[]
  resources?: () => { freeMemory: number; totalMemory: number; processRss: number; loadAverage: number; cpuCount: number }
  getProviderId?: (task: Task) => string | undefined
  providerConcurrency?: Record<string, number>
  sessionIdleMs?: number
} = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'barn-task-runner-'))
  const sessions = new SessionStore(join(directory, 'sessions.db'), new AesGcmEventCipher(randomBytes(32)))
  await sessions.initialize()
  const tasks = new TaskService(sessions.tasks)
  const agent = new FakeAgent()
  const threads = options.threads ?? (options.withThreads === true ? new ThreadService(sessions.threads) : undefined)
  const runner = new TaskRunner(
    agent,
    tasks,
    sessions,
    {
      ...(maxConcurrent === null ? {} : { maxConcurrent }),
      ...(options.getProviderId === undefined ? {} : { getProviderId: options.getProviderId }),
      ...(options.providerConcurrency === undefined ? {} : { providerConcurrency: options.providerConcurrency }),
      ...(options.sessionIdleMs === undefined ? {} : { sessionIdleMs: options.sessionIdleMs }),
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.taskEffectsForTask === undefined ? {} : { taskEffectsForTask: options.taskEffectsForTask }),
      resources: options.resources ?? (() => ({
        freeMemory: 8 * 1024 * 1024 * 1024,
        totalMemory: 16 * 1024 * 1024 * 1024,
        processRss: 512 * 1024 * 1024,
        loadAverage: 0,
        cpuCount: 8,
      })),
    },
    threads,
  )
  return { sessions, tasks, agent, runner, threads }
}

async function waitForTask(
  tasks: TaskService,
  taskId: string,
  predicate: (task: Task) => boolean,
  timeout = 3_000,
): Promise<Task> {
  let latest: Task | undefined
  await vi.waitFor(() => {
    latest = tasks.get(taskId)
    expect(predicate(latest)).toBe(true)
  }, { timeout })
  return latest!
}

function finishWorker(
  h: Awaited<ReturnType<typeof harness>>,
  sessionId: string,
  text = 'Task completed with a verified result.',
): void {
  h.sessions.append(sessionId, [{
    type: 'agent.message',
    data: {
      message: {
        role: 'assistant',
        content: text,
        timestamp: Date.now(),
      },
      actorRole: 'worker',
    },
    actor: { kind: 'agent', id: 'worker' },
  }])
  h.agent.emit({
    type: 'run.status',
    sessionId,
    runId: `run-${Date.now()}`,
    status: 'idle',
  })
}

describe('TaskRunner', () => {
  it('creates a Session, runs a queued task, and completes it', async () => {
    const h = await harness()
    h.runner.start()
    const task = h.tasks.create({
      title: 'Summarize the project notes',
      origin: 'user',
      prompt: 'Read the notes and produce a concise summary.',
    })

    const running = await waitForTask(h.tasks, task.id, (current) => current.status === 'running')
    expect(running.sessionId).toBeDefined()
    expect(h.tasks.progress(task.id)).toMatchObject({
      taskId: task.id,
      status: 'running',
      phase: 'starting',
    })
    expect(h.agent.prompt).toHaveBeenCalledWith(
      running.sessionId,
      'Read the notes and produce a concise summary.',
      [],
      undefined,
      undefined,
      expect.objectContaining({
        projectUserMessage: false,
        userActorRole: 'router',
        assistantActorRole: 'worker',
        visibleMetadata: { taskId: task.id },
      }),
    )

    h.agent.emit({
      type: 'tool.started',
      sessionId: running.sessionId!,
      runId: 'run-progress',
      toolCallId: 'tool-1',
      toolName: 'browser_observe',
      arguments: '{}',
    })
    expect(h.tasks.progress(task.id)).toMatchObject({
      status: 'running',
      phase: 'tool',
      toolName: 'browser_observe',
    })

    finishWorker(h, running.sessionId!, 'The project notes were summarized.')
    await waitForTask(h.tasks, task.id, (current) => current.status === 'completed')
    expect(h.tasks.progress(task.id)).toMatchObject({ status: 'completed', phase: 'completed' })
    expect(h.tasks.get(task.id).result).toMatchObject({
      outcome: 'completed',
      summary: 'The project notes were summarized.',
      evidenceRefs: [expect.stringContaining('session:')],
    })
    expect(h.sessions.read(running.sessionId!).some((event) => (
      event.type === 'task.result'
      && event.actor.id === 'router'
      && isRecord(event.data)
      && isRecord(event.data.result)
      && event.data.result.outcome === 'completed'
    ))).toBe(true)
    expect(h.sessions.taskRuns.latest(task.id)).toMatchObject({
      status: 'completed',
      attempt: 1,
      guardState: 'watching',
      runtimeId: `runtime:${running.sessionId}`,
    })
    h.runner.stop()
    h.sessions.close()
  })

  it('projects a routine Task result without writing it into the Router thread', async () => {
    const h = await harness(1, { withThreads: true })
    h.runner.start()
    const task = h.tasks.create({
      title: 'Review GitHub issue #42: deployment failure',
      origin: 'automation',
      presentation: 'routine',
      prompt: 'Analyze the deployment failure.',
      visiblePrompt: 'acme/payments issue #42\nState: open\nDeployment failed after upgrade.',
    })
    const running = await waitForTask(h.tasks, task.id, (current) => current.status === 'running')
    finishWorker(h, running.sessionId!, `The deployment failed after the migration step.

<routine_card>
{"title":"Review the retry fix before release","prompt":"帮我复核 GitHub issue #42 的支付重试修复，确认迁移步骤风险。"}
</routine_card>`)

    await waitForTask(h.tasks, task.id, (current) => current.status === 'completed')
    expect(h.tasks.get(task.id).result).toMatchObject({
      summary: 'The deployment failed after the migration step.',
      routine: {
        title: 'Review the retry fix before release',
        prompt: '帮我复核 GitHub issue #42 的支付重试修复，确认迁移步骤风险。',
      },
    })
    expect(h.sessions.routines.list()).toMatchObject([{
      taskId: task.id,
      title: 'Review the retry fix before release',
      quote: 'acme/payments issue #42 State: open Deployment failed after upgrade.',
      prompt: '帮我复核 GitHub issue #42 的支付重试修复，确认迁移步骤风险。',
      sourceLabel: 'GitHub',
    }])
    expect(h.threads?.listMessages({ limit: 100 }).some((message) => (
      message.metadata.taskResult === true && message.metadata.taskId === task.id
    ))).toBe(false)
    h.runner.stop()
    h.sessions.close()
  })

  it('keeps a Task waiting for approval when the Worker reports a pending external effect', async () => {
    const approvalId = '11111111-1111-4111-8111-111111111111'
    const h = await harness(1, {
      taskEffectsForTask: () => [{
        id: 'action-1',
        status: 'pending_approval',
        approvalId,
      }],
    })
    h.runner.start()
    const task = h.tasks.create({
      title: 'Send the update',
      origin: 'user',
      prompt: 'Send the update to the team.',
    })
    const running = await waitForTask(h.tasks, task.id, (current) => current.status === 'running')

    h.tasks.requestApproval(task.id, approvalId, 'Send the prepared update.')
    finishWorker(h, running.sessionId!, 'The message is waiting for approval.')

    const waiting = await waitForTask(h.tasks, task.id, (current) => (
      current.status === 'waiting' && current.result !== undefined
    ))
    expect(waiting).toMatchObject({
      status: 'waiting',
      waitingReason: 'approval',
      approvalId,
      result: {
        outcome: 'needs_review',
        summary: 'The message is waiting for approval.',
      },
    })
    h.runner.stop()
    h.sessions.close()
  })

  it('projects the final task answer into the principal thread with its Router request', async () => {
    const h = await harness()
    const threads = new ThreadService(h.sessions.threads)
    h.runner.stop()
    const runner = new TaskRunner(
      h.agent,
      h.tasks,
      h.sessions,
      {
        maxConcurrent: 1,
        routerRequestIdForTask: () => 'router-task-result',
      },
      threads,
    )
    runner.start()
    const task = h.tasks.create({
      title: 'Summarize the project notes',
      origin: 'user',
      prompt: 'Read the notes and produce a concise summary.',
    })
    const running = await waitForTask(h.tasks, task.id, (current) => current.status === 'running')
    h.sessions.append(running.sessionId!, [{
      type: 'agent.message',
      data: {
        message: {
          role: 'assistant',
          content: 'The notes cover three decisions and two follow-ups.',
          timestamp: Date.now(),
        },
        actorRole: 'worker',
      },
      actor: { kind: 'agent', id: 'barn' },
    }, {
      type: 'agent.message',
      data: {
        message: {
          role: 'assistant',
          content: 'Router coordination reply.',
          timestamp: Date.now(),
        },
        actorRole: 'router',
      },
      actor: { kind: 'agent', id: 'router' },
    }])
    h.agent.emit({
      type: 'run.status',
      sessionId: running.sessionId!,
      runId: 'run-result',
      status: 'idle',
    })

    await waitForTask(h.tasks, task.id, (current) => current.status === 'completed')
    await vi.waitFor(() => {
      expect(threads.listMessages().at(-1)).toMatchObject({
        role: 'assistant',
        content: 'The notes cover three decisions and two follow-ups.',
        metadata: expect.objectContaining({
          taskId: task.id,
          taskResult: true,
          routerRequestId: 'router-task-result',
        }),
      })
    })
    runner.stop()
    h.sessions.close()
  })

  it('waits until scheduledFor before delivering a reminder task', async () => {
    let now = new Date('2026-11-18T00:00:00.000Z')
    const directory = await mkdtemp(join(tmpdir(), 'barn-task-reminder-'))
    const sessions = new SessionStore(join(directory, 'sessions.db'), new AesGcmEventCipher(randomBytes(32)))
    await sessions.initialize()
    const tasks = new TaskService(sessions.tasks)
    const threads = new ThreadService(sessions.threads)
    const agent = new FakeAgent()
    const runner = new TaskRunner(agent, tasks, sessions, { now: () => now }, threads)
    runner.start()
    const task = tasks.create({
      title: 'Bring the return',
      origin: 'user',
      kind: 'reminder',
      scheduledFor: '2026-11-18T01:00:00.000Z',
      prompt: 'Remind me to bring the return.',
      visiblePrompt: 'Remind me to bring the return.',
    })

    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(tasks.get(task.id).status).toBe('queued')
    expect(agent.prompt).not.toHaveBeenCalled()

    now = new Date('2026-11-18T01:00:01.000Z')
    runner.kick()
    await waitForTask(tasks, task.id, (current) => current.status === 'completed')
    expect(agent.prompt).not.toHaveBeenCalled()
    expect(threads.listMessages().at(-1)).toMatchObject({
      role: 'assistant',
      content: 'Reminder: Remind me to bring the return.',
      metadata: expect.objectContaining({
        taskId: task.id,
        routineId: task.id,
        routineDelivery: true,
      }),
    })
    runner.stop()
    sessions.close()
  })

  it('runs due routines even when future routines are queued', async () => {
    let now = new Date('2026-11-19T08:00:02.000Z')
    const h = await harness(1, { now: () => now })
    h.runner.start()
    const future = h.tasks.create({
      title: 'Tomorrow reminder',
      origin: 'user',
      kind: 'reminder',
      scheduledFor: '2026-11-20T01:00:00.000Z',
      prompt: 'Tomorrow reminder.',
      visiblePrompt: 'Tomorrow reminder.',
    })
    const due = h.tasks.create({
      title: 'Due now',
      origin: 'user',
      kind: 'reminder',
      scheduledFor: '2026-11-19T07:59:00.000Z',
      prompt: 'Due now.',
      visiblePrompt: 'Due now.',
    })

    await waitForTask(h.tasks, due.id, (current) => current.status === 'completed')
    expect(h.tasks.get(future.id).status).toBe('queued')
    now = new Date('2026-11-20T01:00:01.000Z')
    h.runner.kick()
    await waitForTask(h.tasks, future.id, (current) => current.status === 'completed')
    h.runner.stop()
    h.sessions.close()
  })

  it('reschedules a recurring routine after delivering the current occurrence', async () => {
    const h = await harness()
    const threads = new ThreadService(h.sessions.threads)
    h.runner.stop()
    const runner = new TaskRunner(h.agent, h.tasks, h.sessions, { maxConcurrent: 1 }, threads)
    runner.start()
    const previous = new Date(Date.now() - 1_000).toISOString()
    const task = h.tasks.create({
      title: 'Stand up',
      origin: 'user',
      kind: 'reminder',
      scheduledFor: previous,
      recurrence: 'daily',
      timezone: 'Asia/Shanghai',
      prompt: 'Stand up for a moment.',
      visiblePrompt: 'Stand up for a moment.',
    })

    await vi.waitFor(() => {
      const current = h.tasks.get(task.id)
      expect(current.status).toBe('queued')
      expect(current.scheduledFor).toBeDefined()
      expect(new Date(current.scheduledFor!).getTime()).toBeGreaterThan(Date.now())
    })
    expect(h.tasks.get(task.id).recurrence).toBe('daily')
    expect(threads.listMessages().at(-1)).toMatchObject({
      role: 'assistant',
      content: 'Reminder: Stand up for a moment.',
      metadata: expect.objectContaining({ routineDelivery: true }),
    })
    runner.stop()
    h.sessions.close()
  })

  it('waits for input instead of launching a task without instructions', async () => {
    const h = await harness()
    h.runner.start()
    const task = h.tasks.create({ title: 'Plan tomorrow', origin: 'user' })

    await waitForTask(h.tasks, task.id, (current) => current.status === 'waiting')
    expect(h.tasks.get(task.id)).toMatchObject({
      waitingReason: 'input',
      detail: 'Add instructions before this task can run.',
    })
    expect(h.agent.prompt).not.toHaveBeenCalled()
    h.runner.stop()
    h.sessions.close()
  })

  it('marks a task failed when the Agent cannot start the run', async () => {
    const h = await harness()
    h.agent.prompt.mockRejectedValueOnce(new Error('Configure a default model before chatting'))
    h.runner.start()
    const task = h.tasks.create({ title: 'Draft an email', origin: 'user', prompt: 'Draft a short email.' })

    await waitForTask(h.tasks, task.id, (current) => current.status === 'failed')
    expect(h.tasks.get(task.id).detail).toBe('Configure a default model before chatting')
    h.runner.stop()
    h.sessions.close()
  })

  it('marks the active task failed when the Agent Worker crashes', async () => {
    const h = await harness()
    h.runner.start()
    const task = h.tasks.create({ title: 'Analyze the files', origin: 'user', prompt: 'Analyze them.' })
    const running = await waitForTask(h.tasks, task.id, (current) => current.status === 'running')
    h.agent.emit({
      type: 'session.updated',
      session: {
        id: running.sessionId!,
        title: 'Analyze the files',
        status: 'failed',
        hasUnreadResult: true,
        pinned: false,
        createdAt: running.createdAt,
        updatedAt: running.updatedAt,
      },
    })

    await waitForTask(h.tasks, task.id, (current) => current.status === 'failed')
    expect(h.tasks.get(task.id).detail).toBe('The Agent Worker stopped unexpectedly.')
    h.runner.stop()
    h.sessions.close()
  })

  it('cancels the old run and restarts only the Worker when rerouted', async () => {
    const h = await harness()
    h.runner.start()
    const task = h.tasks.create({
      title: 'Search recent news',
      origin: 'user',
      prompt: 'Search recent news on Xinhua.',
    })
    const firstRun = await waitForTask(h.tasks, task.id, (current) => current.status === 'running')

    h.tasks.reroute(task.id, 'Use Baidu instead of Xinhua.')
    await vi.waitFor(() => expect(h.agent.cancel).toHaveBeenCalledWith(firstRun.sessionId))
    const reroutedRun = await vi.waitFor(() => {
      const current = h.tasks.get(task.id)
      expect(current.status).toBe('running')
      expect(h.agent.prompt).toHaveBeenCalledTimes(2)
      expect(current.sessionId).toBe(firstRun.sessionId)
      return current
    })
    expect(reroutedRun.prompt).toContain('Use Baidu instead of Xinhua.')
    expect(h.agent.prompt).toHaveBeenLastCalledWith(
      reroutedRun.sessionId,
      'Use Baidu instead of Xinhua.',
      [],
      undefined,
      'Use Baidu instead of Xinhua.',
      expect.objectContaining({
        assistantActorRole: 'worker',
        recordUserMessage: false,
        projectAssistantMessage: false,
      }),
    )
    finishWorker(h, reroutedRun.sessionId!)
    await waitForTask(h.tasks, task.id, (current) => current.status === 'completed')
    h.runner.stop()
    h.sessions.close()
  })

  it('does not fail a requeued task when the cancelled run rejects its prompt', async () => {
    const h = await harness()
    let rejectFirstPrompt: ((error: Error) => void) | undefined
    h.agent.prompt.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      rejectFirstPrompt = reject
    }))
    h.runner.start()
    const task = h.tasks.create({ title: 'Search news', origin: 'user', prompt: 'Search on Xinhua.' })
    const firstRun = await waitForTask(h.tasks, task.id, (current) => current.status === 'running')

    h.tasks.reroute(task.id, 'Use Baidu instead.')
    await vi.waitFor(() => expect(h.agent.cancel).toHaveBeenCalledWith(firstRun.sessionId))
    rejectFirstPrompt?.(new Error('Worker cancelled'))
    const reroutedRun = await vi.waitFor(() => {
      const current = h.tasks.get(task.id)
      expect(h.agent.prompt).toHaveBeenCalledTimes(2)
      expect(current.status).toBe('running')
      return current
    })
    expect(reroutedRun.sessionId).toBe(firstRun.sessionId)

    finishWorker(h, reroutedRun.sessionId!)
    await waitForTask(h.tasks, task.id, (current) => current.status === 'completed')
    h.runner.stop()
    h.sessions.close()
  })

  it('runs independent tasks in parallel up to the configured concurrency', async () => {
    const h = await harness(2)
    h.runner.start()
    const first = h.tasks.create({ title: 'First', origin: 'user', prompt: 'Run first.' })
    const second = h.tasks.create({ title: 'Second', origin: 'user', prompt: 'Run second.' })

    await vi.waitFor(() => {
      expect(h.tasks.get(first.id).status).toBe('running')
      expect(h.tasks.get(second.id).status).toBe('running')
    })
    expect(h.agent.prompt).toHaveBeenCalledTimes(2)
    h.runner.stop()
    h.sessions.close()
  })

  it('cancels the active Session when the task is cancelled', async () => {
    const h = await harness()
    h.runner.start()
    const task = h.tasks.create({ title: 'Long analysis', origin: 'automation', prompt: 'Analyze every file.' })
    const running = await waitForTask(h.tasks, task.id, (current) => current.status === 'running')
    h.tasks.updateStatus(task.id, { status: 'cancelled', detail: 'Cancelled by the user.' })

    await vi.waitFor(() => expect(h.agent.cancel).toHaveBeenCalledWith(running.sessionId))
    expect(h.tasks.get(task.id).status).toBe('cancelled')
    h.runner.stop()
    h.sessions.close()
  })

  it('starts a waiting person task before older automation work when a slot frees', async () => {
    const h = await harness(1)
    h.runner.start()
    const first = h.tasks.create({ title: 'Automation one', origin: 'automation', prompt: 'Run automation one.' })
    const firstRun = await waitForTask(h.tasks, first.id, (current) => current.status === 'running')
    const second = h.tasks.create({ title: 'Automation two', origin: 'automation', prompt: 'Run automation two.' })
    const person = h.tasks.create({ title: 'Person request', origin: 'user', prompt: 'Run the person request.' })

    finishWorker(h, firstRun.sessionId!)
    const personRun = await waitForTask(h.tasks, person.id, (current) => current.status === 'running')
    expect(h.tasks.get(second.id).status).toBe('queued')
    expect(personRun.title).toBe('Person request')
    h.runner.stop()
    h.sessions.close()
  })

  it('keeps one task running at the configured concurrency', async () => {
    const h = await harness(1)
    h.runner.start()
    const first = h.tasks.create({ title: 'First', origin: 'user', prompt: 'Run first.' })
    const second = h.tasks.create({ title: 'Second', origin: 'user', prompt: 'Run second.' })

    await vi.waitFor(() => {
      const statuses = [h.tasks.get(first.id).status, h.tasks.get(second.id).status]
      expect(statuses.filter((status) => status === 'running')).toHaveLength(1)
      expect(statuses.filter((status) => status === 'queued')).toHaveLength(1)
    })
    const runningTask = h.tasks.get(first.id).status === 'running' ? h.tasks.get(first.id) : h.tasks.get(second.id)
    const queuedTask = runningTask.id === first.id ? second : first
    finishWorker(h, runningTask.sessionId!)
    await waitForTask(h.tasks, queuedTask.id, (current) => current.status === 'running')
    h.runner.stop()
    h.sessions.close()
  })

  it('has no fixed task-count ceiling by default', async () => {
    const h = await harness(null)
    h.runner.start()
    const tasks = Array.from({ length: 5 }, (_, index) => h.tasks.create({
      title: `Parallel ${index}`,
      origin: 'user',
      prompt: `Run parallel task ${index}.`,
    }))

    await vi.waitFor(() => {
      expect(tasks.every((task) => h.tasks.get(task.id).status === 'running')).toBe(true)
    })
    expect(h.agent.prompt).toHaveBeenCalledTimes(5)
    h.runner.stop()
    h.sessions.close()
  })

  it('reuses one Session for related Tasks in the same affinity lane', async () => {
    const h = await harness(1)
    h.runner.start()
    const first = h.tasks.create({
      title: 'First in lane',
      origin: 'user',
      prompt: 'Build the initial context.',
      affinityKey: 'lane-a',
    })
    const firstRun = await waitForTask(h.tasks, first.id, (task) => task.status === 'running')
    finishWorker(h, firstRun.sessionId!, 'The first context is ready.')
    await waitForTask(h.tasks, first.id, (task) => task.status === 'completed')

    const second = h.tasks.create({
      title: 'Second in lane',
      origin: 'user',
      prompt: 'Continue using the first context.',
      affinityKey: 'lane-a',
      continuedFromTaskId: first.id,
    })
    const secondRun = await waitForTask(h.tasks, second.id, (task) => task.status === 'running')
    expect(secondRun.sessionId).toBe(firstRun.sessionId)
    expect(h.agent.prompt).toHaveBeenLastCalledWith(
      firstRun.sessionId,
      'Continue using the first context.',
      [],
      undefined,
      undefined,
      expect.objectContaining({ recordUserMessage: true }),
    )
    h.runner.stop()
    h.sessions.close()
  })

  it('serializes related Tasks while their shared Session is running', async () => {
    const h = await harness(2)
    h.runner.start()
    const first = h.tasks.create({
      title: 'First lane task',
      origin: 'user',
      prompt: 'Work in the lane.',
      affinityKey: 'lane-serial',
    })
    const second = h.tasks.create({
      title: 'Second lane task',
      origin: 'user',
      prompt: 'Continue in the lane.',
      affinityKey: 'lane-serial',
    })
    const firstRun = await waitForTask(h.tasks, first.id, (task) => task.status === 'running')
    expect(h.tasks.get(second.id).status).toBe('queued')
    expect(h.agent.prompt).toHaveBeenCalledTimes(1)

    finishWorker(h, firstRun.sessionId!, 'First lane task completed.')
    await waitForTask(h.tasks, first.id, (task) => task.status === 'completed')
    await waitForTask(h.tasks, second.id, (task) => task.status === 'running', 5_000)
    expect(h.tasks.get(second.id).sessionId).toBe(firstRun.sessionId)
    h.runner.stop()
    h.sessions.close()
  })

  it('serializes Tasks that claim the same workspace for writes', async () => {
    const h = await harness(2)
    h.runner.start()
    const first = h.tasks.create({
      title: 'Write A',
      origin: 'user',
      prompt: 'Write in the workspace.',
      workingDirectory: '/tmp/shared-barn-workspace',
      contract: writeContract(),
    })
    const second = h.tasks.create({
      title: 'Write B',
      origin: 'user',
      prompt: 'Write again in the workspace.',
      workingDirectory: '/tmp/shared-barn-workspace',
      contract: writeContract(),
    })
    const firstRun = await waitForTask(h.tasks, first.id, (task) => task.status === 'running')
    expect(h.tasks.get(second.id).status).toBe('queued')
    expect(h.agent.prompt).toHaveBeenCalledTimes(1)

    finishWorker(h, firstRun.sessionId!, 'First write complete.')
    await waitForTask(h.tasks, second.id, (task) => task.status === 'running')
    h.runner.stop()
    h.sessions.close()
  })

  it('respects a Provider concurrency lane when one is configured', async () => {
    const h = await harness(2, {
      getProviderId: () => 'provider-a',
      providerConcurrency: { 'provider-a': 1 },
    })
    h.runner.start()
    const first = h.tasks.create({ title: 'Provider A', origin: 'user', prompt: 'Run A.' })
    const second = h.tasks.create({ title: 'Provider B', origin: 'user', prompt: 'Run B.' })
    const firstRun = await waitForTask(h.tasks, first.id, (task) => task.status === 'running')
    expect(h.tasks.get(second.id).status).toBe('queued')
    finishWorker(h, firstRun.sessionId!, 'Provider A complete.')
    await waitForTask(h.tasks, second.id, (task) => task.status === 'running')
    h.runner.stop()
    h.sessions.close()
  })

  it('keeps new work queued under critical memory pressure', async () => {
    const h = await harness(2, {
      resources: () => ({
        freeMemory: 256 * 1024 * 1024,
        totalMemory: 16 * 1024 * 1024 * 1024,
        processRss: 12 * 1024 * 1024 * 1024,
        loadAverage: 0,
        cpuCount: 8,
      }),
    })
    h.runner.start()
    const first = h.tasks.create({ title: 'Memory A', origin: 'user', prompt: 'Run A.' })
    const second = h.tasks.create({ title: 'Memory B', origin: 'user', prompt: 'Run B.' })
    await waitForTask(h.tasks, first.id, (task) => task.status === 'running')
    expect(h.tasks.get(second.id).status).toBe('queued')
    expect(h.agent.prompt).toHaveBeenCalledTimes(1)
    h.runner.stop()
    h.sessions.close()
  })

  it('closes idle Session runtime while keeping the durable transcript', async () => {
    let now = new Date('2026-11-18T00:00:00.000Z')
    const h = await harness(1, {
      now: () => now,
      sessionIdleMs: 30_000,
    })
    h.runner.start()
    const task = h.tasks.create({ title: 'Idle session', origin: 'user', prompt: 'Run once.' })
    const running = await waitForTask(h.tasks, task.id, (current) => current.status === 'running')
    finishWorker(h, running.sessionId!, 'Done.')
    await waitForTask(h.tasks, task.id, (current) => current.status === 'completed')
    now = new Date(now.getTime() + 31_000)

    expect(await h.runner.reapIdleSessions()).toBe(1)
    expect(h.agent.closeSession).toHaveBeenCalledWith(running.sessionId)
    expect(h.sessions.read(running.sessionId!).length).toBeGreaterThan(0)
    h.runner.stop()
    h.sessions.close()
  })
})

function writeContract() {
  return {
    objective: 'Write to the shared workspace.',
    deliverable: 'Changed files.',
    constraints: [],
    inputRefs: [],
    sourceRefs: [],
    acceptanceCriteria: [],
    forbiddenActions: [],
    risk: 'local_write' as const,
    executionLane: 'background' as const,
    expectedArtifacts: [],
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
