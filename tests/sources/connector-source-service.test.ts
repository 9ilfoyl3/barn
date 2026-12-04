import { randomBytes } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type {
  AutomationSettings,
  ConnectorCallInput,
  ConnectorCallResult,
  ConnectorIdentity,
  ConnectorInstance,
} from '../../src/shared/models'
import { AesGcmEventCipher } from '../../src/main/session/event-cipher'
import { SessionStore } from '../../src/main/session/session-store'
import { ConnectorSourceService, type ConnectorReadClient } from '../../src/main/sources/connector-source-service'
import type { ConnectorSemanticClassifier } from '../../src/main/sources/connector-semantic-classifier'
import { DingtalkEventSource } from '../../src/main/connectors/dingtalk-event-source'
import { GithubEventSource } from '../../src/main/connectors/github-event-source'
import { TaskService } from '../../src/main/tasks/task-service'

interface Harness {
  directory: string
  sessions: SessionStore
  tasks: TaskService
  service: ConnectorSourceService
  connector: FakeConnector
}

class FakeConnector implements ConnectorReadClient {
  kind: 'github' | 'dingtalk' = 'github'
  status: ConnectorInstance['status'] = 'ready'
  issues: Record<string, unknown>[] = []
  pullRequests: Record<string, unknown>[] = []
  messages: Record<string, unknown>[] = []
  todos: Record<string, unknown>[] = []
  repositories: Record<string, unknown>[] = []
  users: Record<string, unknown>[] = []
  chats: Record<string, unknown>[] = []
  identityValue: ConnectorIdentity | undefined = { id: 'user-self', name: '成佳铭', aliases: ['成佳铭'] }
  private readonly githubEvents = new GithubEventSource()
  private readonly dingtalkEvents = new DingtalkEventSource()

  async list(): Promise<ConnectorInstance[]> {
    return [{
      id: 'github-connector',
      kind: this.kind,
      name: this.kind === 'github' ? 'GitHub work' : 'DingTalk work',
      enabled: true,
      configured: true,
      status: this.status,
      config: {},
      capabilities: [],
      createdAt: '2026-11-26T00:00:00.000Z',
      updatedAt: '2026-11-26T00:00:00.000Z',
    }]
  }

  async callRead(input: ConnectorCallInput): Promise<ConnectorCallResult> {
    if (input.capability === 'github.listIssues') return { kind: 'result', value: { issues: this.issues } }
    if (input.capability === 'github.listPullRequests') return { kind: 'result', value: { pullRequests: this.pullRequests } }
    if (input.capability === 'github.listRepositories') return { kind: 'result', value: { repositories: this.repositories } }
    if (input.capability === 'dingtalk.chatList') return { kind: 'result', value: { chats: this.chats } }
    if (input.capability === 'dingtalk.chatSearch') return { kind: 'result', value: { messages: this.messages } }
    if (input.capability === 'dingtalk.contactSearch') return { kind: 'result', value: { users: this.users } }
    if (input.capability === 'dingtalk.messageList') return { kind: 'result', value: { messages: this.messages } }
    if (input.capability === 'dingtalk.todoList') return { kind: 'result', value: { tasks: this.todos } }
    throw new Error(`Unexpected capability: ${input.capability}`)
  }

  async identity(): Promise<ConnectorIdentity | undefined> {
    return this.identityValue
  }

  eventSource(kind: string) {
    if (kind === 'github') return this.githubEvents
    if (kind === 'dingtalk') return this.dingtalkEvents
    return undefined
  }
}

async function harness(settings: AutomationSettings = {
  mode: 'observe',
  maxPendingSuggestions: 20,
  suggestionCooldownMinutes: 0,
}, semanticClassifier?: ConnectorSemanticClassifier, options: {
  now?: () => Date
  catchUpGapMs?: number
} = {}): Promise<Harness> {
  const directory = await mkdtemp(join(tmpdir(), 'barn-connector-source-service-'))
  const sessions = new SessionStore(join(directory, 'sessions.db'), new AesGcmEventCipher(randomBytes(32)))
  await sessions.initialize()
  const tasks = new TaskService(sessions.tasks)
  const connector = new FakeConnector()
  const service = new ConnectorSourceService(sessions.connectorSources, tasks, connector, {
    pollIntervalMs: 0,
    getAutomationSettings: () => settings,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.catchUpGapMs === undefined ? {} : { catchUpGapMs: options.catchUpGapMs }),
    ...(semanticClassifier === undefined ? {} : { semanticClassifier }),
  })
  return { directory, sessions, tasks, service, connector }
}

describe('ConnectorSourceService', () => {
  it('records a baseline, then proposes one task for changed GitHub issues', async () => {
    const h = await harness()
    h.connector.issues = [issue(1, 'Payment retries fail', '2026-11-26T00:00:00.000Z')]
    const source = h.service.create({
      name: 'Payments',
      config: {
        kind: 'github',
        connectorId: 'github-connector',
        owner: 'acme',
        repo: 'payments',
        events: ['issues', 'pullRequests'],
        pollSeconds: 60,
      },
    })
    await h.service.pollNow()
    expect(h.tasks.list()).toHaveLength(0)
    expect(h.sessions.connectorSources.state(source.id)).toMatchObject({ initialized: true })
    expect(h.sessions.connectorSources.listEvents(source.id)).toHaveLength(1)

    h.connector.issues = [issue(1, 'Payment retries fail after upgrade', '2026-11-26T01:00:00.000Z')]
    await h.service.pollNow()
    expect(h.tasks.list()).toMatchObject([{
      status: 'proposed',
      origin: 'automation',
      presentation: 'task',
      title: 'Review GitHub acme/payments issue #1: Payment retries fail after upgrade',
    }])
    const task = h.tasks.list()[0]!
    expect(h.sessions.connectorSources.listEvents(source.id)[0]?.taskId).toBe(task.id)
    expect(h.sessions.connectorSources.openTaskForMatter('github:acme/payments:issue:1')).toBe(task.id)

    await h.service.pollNow()
    expect(h.tasks.list()).toHaveLength(1)
    expect(h.sessions.connectorSources.listEvents(source.id)).toHaveLength(2)
    h.sessions.close()
  })

  it('retries a connector whose previous call left it in an error state', async () => {
    const h = await harness()
    h.connector.status = 'error'
    h.connector.issues = [issue(1, 'Recovered after a transient failure', '2026-11-26T00:00:00.000Z')]
    const source = h.service.create({
      name: 'Recovery watch',
      config: {
        kind: 'github',
        connectorId: 'github-connector',
        owner: 'acme',
        repo: 'payments',
        events: ['issues'],
        pollSeconds: 60,
      },
    })

    await h.service.pollNow()

    expect(h.sessions.connectorSources.listEvents(source.id)).toHaveLength(1)
    h.sessions.close()
  })

  it('keeps the DingTalk message cursor independent from todo activity', async () => {
    const h = await harness()
    h.connector.kind = 'dingtalk'
    h.connector.messages = [dingtalkMessage('m1', 'Baseline message', '2026-11-26T00:00:00.000Z')]
    h.connector.todos = [{ taskId: 'todo-1', title: 'Baseline todo', updatedAt: '2026-11-26T03:00:00.000Z' }]
    const source = h.service.create({
      name: 'Mixed DingTalk watch',
      config: {
        kind: 'dingtalk',
        connectorId: 'github-connector',
        conversationId: 'cid_launch',
        keywords: [],
        events: ['messages', 'todos'],
        pollSeconds: 180,
      },
    })

    await h.service.pollNow()

    expect(h.sessions.connectorSources.state(source.id).cursor).toBe('2026-11-26T00:00:00.000Z')
    h.sessions.close()
  })

  it('does not replay events beyond the first bounded GitHub baseline sample', async () => {
    const h = await harness()
    h.connector.repositories = [
      { fullName: 'acme/payments', owner: 'acme', name: 'payments' },
      { fullName: 'acme/billing', owner: 'acme', name: 'billing' },
    ]
    h.connector.issues = Array.from({ length: 30 }, (_, index) => issue(
      index + 1,
      `Issue ${index + 1}`,
      new Date(Date.UTC(2026, 10, 26, 0, index)).toISOString(),
    ))
    const source = h.service.create({
      name: 'Large GitHub baseline',
      config: {
        kind: 'github',
        connectorId: 'github-connector',
        scope: 'bound-user',
        events: ['issues'],
        pollSeconds: 60,
      },
    })

    await h.service.pollNow()
    expect(h.sessions.connectorSources.listEvents(source.id)).toHaveLength(50)
    await h.service.pollNow()

    expect(h.tasks.list()).toHaveLength(0)
    h.sessions.close()
  })

  it('detects GitHub mentions through the provider-independent trigger policy', async () => {
    const h = await harness()
    h.connector.identityValue = { id: 'octocat', name: 'octocat', aliases: ['octocat'] }
    h.connector.issues = [issue(8, 'Release review', '2026-11-26T00:00:00.000Z')]
    const source = h.service.create({
      name: 'Mention watch',
      config: {
        kind: 'github',
        connectorId: 'github-connector',
        owner: 'acme',
        repo: 'payments',
        trigger: { actors: [], keywords: [], mentionMe: true },
        events: ['issues'],
        pollSeconds: 60,
      },
    })
    await h.service.pollNow()
    expect(h.tasks.list()).toHaveLength(0)

    h.connector.issues = [{
      ...issue(8, 'Release review', '2026-11-26T01:00:00.000Z'),
      body: '@octocat please review this release.',
    }]
    await h.service.pollNow()

    expect(h.tasks.list()).toMatchObject([{
      title: 'Review GitHub acme/payments issue #8: Release review',
    }])
    expect(h.sessions.connectorSources.listEvents(source.id).some((event) => (
      event.summary.includes('Mentions: you')
    ))).toBe(true)
    h.sessions.close()
  })

  it('marks an active analysis watch result as a routine instead of a visible Task', async () => {
    const h = await harness()
    h.connector.issues = [issue(2, 'Build failed', '2026-11-26T00:00:00.000Z')]
    h.service.create({
      name: 'Payments',
      config: {
        kind: 'github',
        connectorId: 'github-connector',
        owner: 'acme',
        repo: 'payments',
        events: ['issues'],
        pollSeconds: 60,
        purpose: 'analysis',
        mode: 'active',
      },
    })
    await h.service.pollNow()

    h.connector.issues = [issue(2, 'Build failed after merge', '2026-11-26T01:00:00.000Z')]
    await h.service.pollNow()
    expect(h.tasks.list()).toMatchObject([{
      status: 'queued',
      origin: 'automation',
      presentation: 'routine',
      title: 'Review GitHub acme/payments issue #2: Build failed after merge',
      visiblePrompt: expect.stringContaining('acme/payments · issue #2'),
    }])
    expect(h.tasks.list()[0]?.prompt).toContain('<routine_card>')
    h.sessions.close()
  })

  it('reuses an open task when another event changes the same matter', async () => {
    const h = await harness()
    h.connector.issues = [issue(7, 'Review release checklist', '2026-11-26T00:00:00.000Z')]
    const source = h.service.create({
      name: 'Release watch',
      config: {
        kind: 'github',
        connectorId: 'github-connector',
        owner: 'acme',
        repo: 'payments',
        events: ['issues'],
        pollSeconds: 60,
      },
    })
    await h.service.pollNow()
    h.connector.issues = [issue(7, 'Review release checklist', '2026-11-26T01:00:00.000Z')]
    await h.service.pollNow()
    expect(h.tasks.list()).toHaveLength(1)
    const task = h.tasks.list()[0]!

    h.connector.issues = [issue(7, 'Review release checklist', '2026-11-26T02:00:00.000Z')]
    await h.service.pollNow()
    expect(h.tasks.list()).toHaveLength(1)
    const events = h.sessions.connectorSources.listEvents(source.id)
    expect(events).toHaveLength(3)
    expect(events.filter((event) => event.taskId === task.id).length).toBe(2)
    h.sessions.close()
  })

  it('queues a task in active mode without changing the source contract', async () => {
    const h = await harness({ mode: 'active', maxPendingSuggestions: 20, suggestionCooldownMinutes: 0 })
    h.connector.issues = [issue(3, 'Draft release notes', '2026-11-26T00:00:00.000Z')]
    h.service.create({
      name: 'Release notes',
      config: {
        kind: 'github',
        connectorId: 'github-connector',
        owner: 'acme',
        repo: 'payments',
        events: ['issues'],
        pollSeconds: 60,
      },
    })
    await h.service.pollNow()
    h.connector.issues = [issue(3, 'Draft release notes', '2026-11-26T01:00:00.000Z')]
    await h.service.pollNow()
    expect(h.tasks.list()).toMatchObject([{ status: 'queued', origin: 'automation' }])
    h.sessions.close()
  })

  it('does not apply the observe-mode suggestion cooldown to active routines', async () => {
    const h = await harness({ mode: 'observe', maxPendingSuggestions: 20, suggestionCooldownMinutes: 60 })
    h.connector.issues = [issue(4, 'First build', '2026-11-26T00:00:00.000Z')]
    h.service.create({
      name: 'Build watch',
      config: {
        kind: 'github',
        connectorId: 'github-connector',
        owner: 'acme',
        repo: 'payments',
        events: ['issues'],
        pollSeconds: 60,
        purpose: 'analysis',
        mode: 'active',
      },
    })
    await h.service.pollNow()
    h.connector.issues = [issue(4, 'Second build', '2026-11-26T01:00:00.000Z')]
    await h.service.pollNow()

    expect(h.tasks.list()).toMatchObject([{
      presentation: 'routine',
      status: 'queued',
      title: 'Review GitHub acme/payments issue #4: Second build',
    }])
    h.sessions.close()
  })

  it('does not create any default watch for DingTalk', async () => {
    const h = await harness()
    h.connector.kind = 'dingtalk'
    expect(await h.service.ensureGithubDefaults()).toHaveLength(0)
    expect(h.service.list()).toHaveLength(0)
    h.sessions.close()
  })

  it('creates one default bound-user GitHub watch and discovers repository activity', async () => {
    const h = await harness()
    h.connector.repositories = [{ fullName: 'acme/payments', owner: 'acme', name: 'payments' }]
    h.connector.issues = [issue(11, 'Default watch issue', '2026-11-26T00:00:00.000Z')]

    const created = await h.service.ensureGithubDefaults()
    expect(created).toHaveLength(1)
    expect(created[0]?.config).toMatchObject({
      kind: 'github',
      connectorId: 'github-connector',
      scope: 'bound-user',
      origin: 'github-default',
      purpose: 'analysis',
      mode: 'active',
    })
    await h.service.pollNow()
    expect(h.sessions.connectorSources.listEvents(created[0]!.id)).toHaveLength(1)
    expect(await h.service.ensureGithubDefaults()).toHaveLength(0)
    expect(h.service.listWatches().filter((source) => source.config.origin === 'github-default')).toHaveLength(1)
    h.sessions.close()
  })

  it('upgrades a previously created default GitHub watch to active analysis', async () => {
    const h = await harness()
    const source = h.service.create({
      name: 'GitHub · repositories',
      config: {
        kind: 'github',
        connectorId: 'github-connector',
        scope: 'bound-user',
        events: ['issues', 'pullRequests'],
        pollSeconds: 120,
        origin: 'github-default',
        purpose: 'analysis',
        mode: 'observe',
      },
    })

    expect(await h.service.ensureGithubDefaults()).toHaveLength(0)
    expect(h.service.list()).toMatchObject([{
      id: source.id,
      config: { origin: 'github-default', purpose: 'analysis', mode: 'active' },
    }])
    h.sessions.close()
  })

  it('creates a router-managed GitHub watch for a repository and selected authors', async () => {
    const h = await harness()
    const source = await h.service.createWatch({
      provider: 'github',
      target: 'https://github.com/acme/payments',
      actors: ['Octocat'],
      keywords: [],
      purpose: 'analysis',
      instruction: 'Watch payment regressions and tell me if a release is blocked.',
    })
    expect(source).toMatchObject({
      name: 'GitHub · acme/payments',
      config: {
        kind: 'github',
        scope: 'repository',
        owner: 'acme',
        repo: 'payments',
        actors: ['octocat'],
        origin: 'router',
        purpose: 'analysis',
        instruction: 'Watch payment regressions and tell me if a release is blocked.',
      },
    })
    expect(h.service.listWatches().some((watch) => watch.id === source.id)).toBe(true)
    expect(h.service.cancelWatch('acme/payments').id).toBe(source.id)
    expect(h.service.listWatches().some((watch) => watch.id === source.id)).toBe(false)
    h.sessions.close()
  })

  it('resolves a DingTalk conversation name and creates a reply watch with the user instruction', async () => {
    const h = await harness()
    h.connector.kind = 'dingtalk'
    h.connector.chats = [{ name: '上线项目群', openConversationId: 'cid_launch' }]
    h.connector.messages = [{
      ...dingtalkMessage('m1', '上线项目需要确认'),
      conversationId: 'cid_launch',
    }]
    h.connector.messages = [h.connector.messages[0]!]
    h.connector.kind = 'dingtalk'
    const source = await h.service.createWatch({
      provider: 'dingtalk',
      target: '上线项目群',
      actors: [],
      keywords: ['上线', '审批'],
      purpose: 'reply',
      instruction: '看到上线审批相关消息时帮我拟一条回复。',
    })
    expect(source.config).toMatchObject({
      kind: 'dingtalk',
      conversationId: 'cid_launch',
      targetLabel: '上线项目群',
      keywords: ['上线', '审批'],
      purpose: 'reply',
      instruction: '看到上线审批相关消息时帮我拟一条回复。',
    })

    await h.service.pollNow()
    h.connector.messages = [
      h.connector.messages[0]!,
      { ...dingtalkMessage('m2', '上线审批还差你确认', '2026-11-26T01:00:00.000Z'), conversationId: 'cid_launch' },
    ]
    await h.service.pollNow()
    expect(h.tasks.list()).toMatchObject([{
      status: 'queued',
      presentation: 'task',
      title: 'Review DingTalk message: 上线审批还差你确认',
    }])
    expect(h.tasks.list()[0]?.prompt).toContain('Watch instruction: 看到上线审批相关消息时帮我拟一条回复。')
    expect(h.tasks.list()[0]?.prompt).toContain('approval-backed external-write path')
    h.sessions.close()
  })

  it('loads missed DingTalk history after a restart without replaying it as routine work', async () => {
    const baseline = Date.now()
    let offsetMs = 0
    const settings: AutomationSettings = {
      mode: 'observe',
      maxPendingSuggestions: 20,
      suggestionCooldownMinutes: 0,
    }
    const h = await harness(settings, undefined, {
      now: () => new Date(baseline + offsetMs),
      catchUpGapMs: 30 * 60_000,
    })
    h.connector.kind = 'dingtalk'
    h.connector.messages = [dingtalkMessage('m1', 'baseline', new Date(baseline - 60 * 60_000).toISOString())]
    const source = h.service.create({
      name: 'Restart catch-up',
      config: {
        kind: 'dingtalk',
        connectorId: 'github-connector',
        conversationId: 'cid_launch',
        keywords: [],
        events: ['messages'],
        pollSeconds: 180,
      },
    })
    await h.service.pollNow()
    expect(h.tasks.list()).toHaveLength(0)

    offsetMs = 70 * 60_000
    h.connector.messages = [
      ...h.connector.messages,
      dingtalkMessage('m2', 'old backlog one', new Date(baseline + 10 * 60_000).toISOString()),
      dingtalkMessage('m3', 'old backlog two', new Date(baseline + 30 * 60_000).toISOString()),
      dingtalkMessage('m4', 'new after reopen', new Date(baseline + 75 * 60_000).toISOString()),
    ]
    const restarted = new ConnectorSourceService(h.sessions.connectorSources, h.tasks, h.connector, {
      pollIntervalMs: 0,
      getAutomationSettings: () => settings,
      now: () => new Date(baseline + offsetMs),
      catchUpGapMs: 30 * 60_000,
    })
    restarted.start()

    await vi.waitFor(() => expect(h.tasks.list()).toHaveLength(1))
    expect(h.tasks.list()[0]?.title).toBe('Review DingTalk message: new after reopen')
    expect(h.sessions.connectorSources.listEvents(source.id)).toHaveLength(4)
    expect(h.sessions.connectorSources.state(source.id).catchUpBefore).toBeUndefined()
    restarted.stop()
    h.sessions.close()
  })

  it('does not mistake a normal slow-poll interval for a restart gap', async () => {
    const baseline = Date.now()
    let offsetMs = 0
    const h = await harness(undefined, undefined, {
      now: () => new Date(baseline + offsetMs),
      catchUpGapMs: 10 * 60_000,
    })
    h.connector.kind = 'dingtalk'
    h.connector.messages = [dingtalkMessage('m1', 'baseline', new Date(baseline - 60 * 60_000).toISOString())]
    h.service.create({
      name: 'Hourly watch',
      config: {
        kind: 'dingtalk',
        connectorId: 'github-connector',
        conversationId: 'cid_launch',
        keywords: [],
        events: ['messages'],
        pollSeconds: 3_600,
      },
    })
    await h.service.pollNow()
    expect(h.tasks.list()).toHaveLength(0)

    offsetMs = 31 * 60_000
    h.connector.messages = [
      ...h.connector.messages,
      dingtalkMessage('m2', 'normal hourly interval', new Date(baseline + 20 * 60_000).toISOString()),
    ]
    await h.service.pollNow()

    expect(h.tasks.list()).toMatchObject([{ title: 'Review DingTalk message: normal hourly interval' }])
    h.sessions.close()
  })

  it('proposes a DingTalk message only after the baseline and keyword filter', async () => {
    const h = await harness()
    h.connector.kind = 'dingtalk'
    h.connector.messages = [dingtalkMessage('m1', '今天上线时间确认一下')]
    const source = h.service.create({
      name: 'Launch group',
      config: {
        kind: 'dingtalk',
        connectorId: 'github-connector',
        conversationId: 'cid_launch',
        keywords: ['上线'],
        events: ['messages', 'todos'],
        pollSeconds: 180,
      },
    })
    await h.service.pollNow()
    expect(h.tasks.list()).toHaveLength(0)
    expect(h.sessions.connectorSources.state(source.id).cursor).toBe('2026-11-26T00:00:00.000Z')

    h.connector.messages = [
      dingtalkMessage('m1', '今天上线时间确认一下'),
      dingtalkMessage('m2', '上线审批还差你确认', '2026-11-26T01:00:00.000Z'),
      dingtalkMessage('m3', '午饭吃什么', '2026-11-26T02:00:00.000Z'),
    ]
    await h.service.pollNow()
    expect(h.tasks.list()).toMatchObject([{
      status: 'proposed',
      title: 'Review DingTalk message: 上线审批还差你确认',
    }])
    expect(h.sessions.connectorSources.listEvents(source.id)).toHaveLength(3)
    h.sessions.close()
  })

  it('uses the model semantic gate for meaning-based DingTalk relevance after the baseline', async () => {
    const classify = vi.fn(async ({ events }: Parameters<ConnectorSemanticClassifier['classify']>[0]) => (
      events.map((event) => ({
        id: event.id,
        matches: event.text.includes('超时'),
        confidence: 0.92,
        category: 'reliability',
      }))
    ))
    const h = await harness(undefined, { classify })
    h.connector.kind = 'dingtalk'
    h.connector.messages = [dingtalkMessage('m1', '今天版本计划确认一下')]
    const source = h.service.create({
      name: '司法标品研发团队',
      config: {
        kind: 'dingtalk',
        connectorId: 'github-connector',
        conversationId: 'cid_launch',
        keywords: [],
        trigger: {
          actors: [],
          keywords: [],
          mentionMe: false,
          semantic: { query: '涉及代码、接口、缺陷或技术实现的问题', minConfidence: 0.7 },
        },
        events: ['messages'],
        pollSeconds: 180,
      },
    })
    await h.service.pollNow()
    expect(h.tasks.list()).toHaveLength(0)

    h.connector.messages = [
      ...h.connector.messages,
      dingtalkMessage('m2', '你们连接超时设置的都只有60s？', '2026-11-26T01:00:00.000Z'),
      dingtalkMessage('m3', '午饭吃什么', '2026-11-26T02:00:00.000Z'),
    ]
    await h.service.pollNow()

    expect(h.tasks.list()).toMatchObject([{
      status: 'proposed',
      title: 'Review DingTalk message: 你们连接超时设置的都只有60s？',
    }])
    expect(classify).toHaveBeenCalledTimes(1)
    expect(classify.mock.calls[0]?.[0].events.map((event) => event.text)).toEqual([
      '你们连接超时设置的都只有60s？',
      '午饭吃什么',
    ])
    expect(h.sessions.connectorSources.listEvents(source.id)).toHaveLength(3)
    h.sessions.close()
  })

  it('lets an explicit mention bypass semantic classification while semantic matches still run', async () => {
    const classify = vi.fn(async ({ events }: Parameters<ConnectorSemanticClassifier['classify']>[0]) => (
      events.map((event) => ({
        id: event.id,
        matches: event.text.includes('接口'),
        confidence: 0.88,
      }))
    ))
    const h = await harness(undefined, { classify })
    h.connector.kind = 'dingtalk'
    h.connector.messages = [dingtalkMessage('m1', '早上好')]
    const source = h.service.create({
      name: '司法标品研发团队',
      config: {
        kind: 'dingtalk',
        connectorId: 'github-connector',
        conversationId: 'cid_launch',
        keywords: [],
        trigger: {
          actors: [],
          keywords: [],
          mentionMe: true,
          semantic: { query: '涉及代码或接口的技术问题', minConfidence: 0.7 },
        },
        events: ['messages'],
        pollSeconds: 180,
      },
    })
    await h.service.pollNow()
    h.connector.messages = [
      ...h.connector.messages,
      dingtalkMessage('m2', '@成佳铭 帮忙看下部署', '2026-11-26T01:00:00.000Z'),
      dingtalkMessage('m3', '这个接口参数要调整', '2026-11-26T02:00:00.000Z'),
      dingtalkMessage('m4', '收到', '2026-11-26T03:00:00.000Z'),
    ]
    await h.service.pollNow()

    expect(h.tasks.list().map((task) => task.title).toSorted()).toEqual([
      'Review DingTalk message: @成佳铭 帮忙看下部署',
      'Review DingTalk message: 这个接口参数要调整',
    ].toSorted())
    expect(classify.mock.calls[0]?.[0].events.map((event) => event.text)).toEqual([
      '这个接口参数要调整',
      '收到',
    ])
    expect(h.sessions.connectorSources.listEvents(source.id)).toHaveLength(4)
    h.sessions.close()
  })

  it('does not advance the cursor when semantic classification fails', async () => {
    let fail = true
    const classify = vi.fn(async ({ events }: Parameters<ConnectorSemanticClassifier['classify']>[0]) => {
      if (fail) throw new Error('classifier unavailable')
      return events.map((event) => ({ id: event.id, matches: true, confidence: 0.9 }))
    })
    const h = await harness(undefined, { classify })
    h.connector.kind = 'dingtalk'
    h.connector.messages = [dingtalkMessage('m1', 'baseline', '2026-11-26T00:00:00.000Z')]
    const source = h.service.create({
      name: 'Semantic retry',
      config: {
        kind: 'dingtalk',
        connectorId: 'github-connector',
        conversationId: 'cid_launch',
        keywords: [],
        trigger: {
          actors: [],
          keywords: [],
          mentionMe: false,
          semantic: { query: 'Anything technical', minConfidence: 0.7 },
        },
        events: ['messages'],
        pollSeconds: 180,
      },
    })
    await h.service.pollNow()
    h.connector.messages = [
      ...h.connector.messages,
      dingtalkMessage('m2', 'technical change', '2026-11-26T01:00:00.000Z'),
    ]
    await h.service.pollNow()
    expect(h.tasks.list()).toHaveLength(0)
    expect(h.sessions.connectorSources.state(source.id).cursor).toBe('2026-11-26T00:00:00.000Z')

    fail = false
    await h.service.pollNow()
    expect(h.tasks.list()).toMatchObject([{ title: 'Review DingTalk message: technical change' }])
    h.sessions.close()
  })
})

function issue(number: number, title: string, updatedAt: string): Record<string, unknown> {
  return {
    number,
    title,
    state: 'open',
    author: 'octocat',
    labels: ['bug'],
    comments: 2,
    htmlUrl: `https://github.com/acme/payments/issues/${number}`,
    createdAt: '2026-11-25T00:00:00.000Z',
    updatedAt,
  }
}

function dingtalkMessage(id: string, text: string, occurredAt = '2026-11-26T00:00:00.000Z'): Record<string, unknown> {
  return {
    messageId: id,
    text,
    senderName: 'Alice',
    createTime: occurredAt,
  }
}
