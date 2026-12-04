import type {
  AutomationSettings,
  ConnectorCallInput,
  ConnectorCallResult,
  ConnectorIdentity,
  ConnectorInstance,
  ConnectorSemanticFilter,
  ConnectorSource,
  ConnectorSourceConfig,
  ConnectorSourceEvent,
  ConnectorTriggerPolicy,
} from '../../shared/models'
import type { CollectedConnectorEvent, ConnectorEventSource } from '../connectors/event-source'
import { latestOccurredAt, recordsFrom, text } from '../connectors/event-source-utils'
import { parseGithubRepository } from '../connectors/github-event-source'
import type { TaskService } from '../tasks/task-service'
import type { ConnectorSourceState, ConnectorSourceStore } from './connector-source-store'
import type { ConnectorSemanticClassifier } from './connector-semantic-classifier'

export interface ConnectorReadClient {
  list(): Promise<ConnectorInstance[]>
  callRead(input: ConnectorCallInput): Promise<ConnectorCallResult>
  identity?(connectorId: string): Promise<ConnectorIdentity | undefined>
  eventSource(kind: string): ConnectorEventSource | undefined
}

export interface ConnectorSourceServiceOptions {
  pollIntervalMs?: number
  maxEventsPerPoll?: number
  maxConcurrentSources?: number
  /** Treat a source that has not reported for this long as resuming from a restart. */
  catchUpGapMs?: number
  now?: () => Date
  getAutomationSettings?: () => AutomationSettings
  semanticClassifier?: ConnectorSemanticClassifier
}

export interface ConnectorWatchRequest {
  provider: 'github' | 'dingtalk'
  connectorId?: string
  target: string
  actors: string[]
  keywords: string[]
  mentionMe?: boolean
  semantic?: ConnectorSemanticFilter
  purpose: 'analysis' | 'reply'
  instruction: string
}

type CollectedEvent = CollectedConnectorEvent

const DEFAULT_SETTINGS: AutomationSettings = {
  mode: 'observe',
  maxPendingSuggestions: 20,
  suggestionCooldownMinutes: 15,
}

/**
 * Collects connector events into a durable source-event pool. The collector is
 * intentionally read-only; proposals and queued tasks are the only outputs.
 */
export class ConnectorSourceService {
  private readonly options: {
    pollIntervalMs: number
    maxEventsPerPoll: number
    maxConcurrentSources: number
    catchUpGapMs: number
    now: () => Date
    getAutomationSettings?: () => AutomationSettings
    semanticClassifier?: ConnectorSemanticClassifier
  }
  private readonly connectorIdentities = new Map<string, ConnectorIdentity | undefined>()
  private timer: NodeJS.Timeout | undefined
  private running = false
  private started = false

  constructor(
    private readonly store: ConnectorSourceStore,
    private readonly tasks: Pick<TaskService, 'create' | 'list'>,
    private readonly connectors: ConnectorReadClient,
    options: ConnectorSourceServiceOptions = {},
  ) {
    this.options = {
      pollIntervalMs: options.pollIntervalMs ?? 30_000,
      maxEventsPerPoll: options.maxEventsPerPoll ?? 50,
      maxConcurrentSources: options.maxConcurrentSources ?? 2,
      catchUpGapMs: options.catchUpGapMs ?? 30 * 60_000,
      now: options.now ?? (() => new Date()),
      ...(options.getAutomationSettings === undefined ? {} : { getAutomationSettings: options.getAutomationSettings }),
      ...(options.semanticClassifier === undefined ? {} : { semanticClassifier: options.semanticClassifier }),
    }
  }

  start(): void {
    if (this.started) return
    this.started = true
    if (this.options.pollIntervalMs > 0) {
      this.timer = setInterval(() => void this.poll(false), this.options.pollIntervalMs)
      this.timer.unref()
    }
    void this.poll(false)
  }

  stop(): void {
    this.started = false
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
  }

  list(): ConnectorSource[] {
    return this.store.list()
  }

  listEvents(sourceId?: string, limit?: number): ConnectorSourceEvent[] {
    return this.store.listEvents(sourceId, limit)
  }

  create(input: Parameters<ConnectorSourceStore['create']>[0]): ConnectorSource {
    const source = this.store.create(input)
    if (this.started) queueMicrotask(() => void this.poll(true))
    return source
  }

  setEnabled(sourceId: string, enabled: boolean): ConnectorSource {
    const source = this.store.setEnabled(sourceId, enabled)
    if (enabled && this.started) queueMicrotask(() => void this.poll(true))
    return source
  }

  remove(sourceId: string): void {
    this.store.remove(sourceId)
  }

  /** Create the no-configuration GitHub observation source for every ready GitHub account. */
  async ensureGithubDefaults(known?: ConnectorInstance[]): Promise<ConnectorSource[]> {
    const connectors = known ?? await this.connectors.list()
    const current = this.store.list()
    const created: ConnectorSource[] = []
    for (const connector of connectors) {
      if (connector.kind !== 'github' || connector.status !== 'ready') continue
      const existingIndex = current.findIndex((source) => source.config.kind === 'github'
        && source.config.connectorId === connector.id
        && source.config.origin === 'github-default')
      if (existingIndex !== -1) {
        const existing = current[existingIndex]!
        if (existing.config.kind === 'github' && existing.config.mode !== 'active') {
          current[existingIndex] = this.store.updateConfig(existing.id, { ...existing.config, mode: 'active' })
        }
        continue
      }
      const source = this.store.create({
        name: `${connector.name} · repositories`,
        config: {
          kind: 'github',
          connectorId: connector.id,
          scope: 'bound-user',
          events: ['issues', 'pullRequests'],
          pollSeconds: 120,
          origin: 'github-default',
          purpose: 'analysis',
          mode: 'active',
          trigger: { actors: [], keywords: [], mentionMe: false },
          instruction: 'Watch issues and pull requests across the connected GitHub user’s repositories. Tell me when something needs my attention.',
        },
      })
      current.push(source)
      created.push(source)
    }
    return created
  }

  async createWatch(input: ConnectorWatchRequest): Promise<ConnectorSource> {
    const connectors = await this.connectors.list()
    const connector = this.resolveConnector(connectors, input)
    const trigger: ConnectorTriggerPolicy = {
      actors: input.actors,
      keywords: input.keywords,
      mentionMe: input.mentionMe === true,
      ...(input.semantic === undefined ? {} : { semantic: input.semantic }),
    }
    const hasTriggerSignals = trigger.keywords.length > 0 || trigger.mentionMe || trigger.semantic !== undefined
    if (input.provider === 'github') {
      const target = input.target.trim()
      if (target.length === 0 || /^(my|all)\s+(repos|repositories)$/iu.test(target) || /^(我的|全部)仓库$/u.test(target)) {
        if (input.purpose === 'analysis' && !hasTriggerSignals) {
          const defaults = await this.ensureGithubDefaults(connectors)
          const existing = this.store.list().find((source) => source.config.kind === 'github'
            && source.config.connectorId === connector.id
            && source.config.origin === 'github-default')
          const source = existing ?? defaults.find((candidate) => candidate.config.connectorId === connector.id)
          if (source === undefined) throw new Error('Could not create the default GitHub watch')
          return source
        }
        const source = this.store.create({
          name: `GitHub · ${connector.name}${input.actors.length === 0 ? '' : ` · ${input.actors.join(', ')}`}`,
          config: {
            kind: 'github',
            connectorId: connector.id,
            scope: 'bound-user',
            ...(input.actors.length === 0 ? {} : { actors: input.actors }),
            trigger,
            events: ['issues', 'pullRequests'],
            pollSeconds: 120,
            origin: 'router',
            purpose: input.purpose,
            mode: 'active',
            instruction: input.instruction,
          },
        })
        if (this.started) queueMicrotask(() => void this.poll(true))
        return source
      }
      const repository = parseGithubRepository(target)
      if (repository === undefined) throw new Error('GitHub watch target must be owner/repository')
      const source = this.store.create({
        name: `GitHub · ${repository.owner}/${repository.repo}`,
        config: {
          kind: 'github',
          connectorId: connector.id,
          scope: 'repository',
          owner: repository.owner,
          repo: repository.repo,
          ...(input.actors.length === 0 ? {} : { actors: input.actors }),
          trigger,
          events: ['issues', 'pullRequests'],
          pollSeconds: 120,
          origin: 'router',
          purpose: input.purpose,
          mode: 'active',
          instruction: input.instruction,
        },
      })
      if (this.started) queueMicrotask(() => void this.poll(true))
      return source
    }

    const target = await this.resolveDingtalkTarget(connector, input)
    const source = this.store.create({
      name: `DingTalk · ${input.target.trim()}`,
      config: {
        kind: 'dingtalk',
        connectorId: connector.id,
        ...target,
        targetLabel: input.target.trim(),
        keywords: input.keywords,
        trigger,
        events: ['messages'],
        pollSeconds: 180,
        origin: 'router',
        purpose: input.purpose,
        mode: 'active',
        instruction: input.instruction,
      },
    })
    if (this.started) queueMicrotask(() => void this.poll(true))
    return source
  }

  listWatches(): ConnectorSource[] {
    return this.store.list().filter((source) => source.enabled)
  }

  cancelWatch(query: string): ConnectorSource {
    const normalized = query.trim().toLocaleLowerCase()
    if (normalized.length === 0) throw new Error('Watch id or name is required')
    const match = this.store.list().find((source) => source.id === query.trim()
      || source.name.toLocaleLowerCase().includes(normalized)
      || (source.config.kind === 'dingtalk' && source.config.targetLabel?.toLocaleLowerCase().includes(normalized)))
    if (match === undefined) throw new Error(`No watch matches: ${query}`)
    this.store.remove(match.id)
    return match
  }

  async pollNow(): Promise<void> {
    await this.poll(true)
  }

  /** Reconcile implicit/default watches after connector configuration changes. */
  kick(): void {
    void this.poll(true)
  }

  private async poll(force: boolean): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      const connectors = await this.connectors.list()
      this.pruneMissingGithubDefaults(connectors)
      await this.ensureGithubDefaults(connectors).catch(() => [])
      const now = this.options.now()
      const due = this.store.list().filter((source) => {
        if (!source.enabled) return false
        return force || source.lastCheckedAt === undefined
          || now.getTime() - Date.parse(source.lastCheckedAt) >= source.config.pollSeconds * 1_000
      })
      await runBounded(due, this.options.maxConcurrentSources, async (source) => {
        try {
          const connector = connectors.find((item) => item.id === source.config.connectorId)
          if (connector === undefined) throw new Error('The connected app for this source was removed')
          if (connector.kind !== source.config.kind) throw new Error('The source and connector types do not match')
          // A previous call's error is health, not configuration. Retry it on
          // the source's normal cadence so a transient provider failure cannot
          // stop every watch for this connector until someone tests it by hand.
          if (connector.status === 'disabled' || connector.status === 'needs_setup') {
            throw new Error(`Connector is not ready: ${connector.status}`)
          }
          const events = await this.collect(source, connector)
          await this.consume(source, events)
          this.store.saveError(source.id, undefined)
        } catch (error) {
          this.store.saveError(source.id, errorMessage(error))
        }
      })
    } finally {
      this.running = false
    }
  }

  private async consume(source: ConnectorSource, collected: CollectedEvent[]): Promise<void> {
    const settings = this.options.getAutomationSettings?.() ?? DEFAULT_SETTINGS
    const now = this.options.now()
    const state = this.withCatchUpBoundary(source, this.store.state(source.id), now)
    const mode = source.config.mode ?? settings.mode

    if (state.initialized !== true) {
      // A first pass is a baseline, never work. Keep the most recent bounded
      // sample for display and set the cursor from the whole read so events
      // beyond the sample cannot surface as new work on the next pass.
      const baselineEvents = sortEvents(collected, 'desc').slice(0, this.options.maxEventsPerPoll)
      const cursor = this.cursorFor(source, collected, state.cursor)
      for (const event of baselineEvents) this.store.recordEvent(source.id, event)
      this.store.saveState(source.id, { initialized: true, ...(cursor === undefined ? {} : { cursor }), ...(state.lastSuggestionAt === undefined ? {} : { lastSuggestionAt: state.lastSuggestionAt }) })
      this.store.markChecked(source.id, latestOccurredAt(collected))
      return
    }

    // Work through a backlog oldest-first. A provider can return more than one
    // bounded batch, and the cursor must never jump over the events left for
    // the next pass.
    const events = sortEvents(collected, 'asc').slice(0, this.options.maxEventsPerPoll)
    const lastEventAt = latestOccurredAt(events)
    const cursor = this.cursorFor(source, events, state.cursor)
    let pendingSuggestions = this.tasks.list().filter((task) => task.status === 'proposed').length
    let lastSuggestionAt = state.lastSuggestionAt === undefined ? 0 : Date.parse(state.lastSuggestionAt)
    let nextLastSuggestion = state.lastSuggestionAt
    const unseen = events.filter((event) => !this.store.hasEvent(source.id, event.eventKey))
    const catchUpBefore = state.catchUpBefore
    const candidates = catchUpBefore === undefined
      ? unseen
      : unseen.filter((event) => event.occurredAt >= catchUpBefore)
    const matchedEventKeys = await this.matchEvents(source, triggerPolicyFor(source.config), candidates)

    for (const event of unseen) {
      const recorded = this.store.recordEvent(source.id, event)
      if (!recorded.created) continue
      if (!matchedEventKeys.has(event.eventKey)) continue

      const existing = this.store.openTaskForMatter(event.matterKey)
      if (existing !== undefined) {
        this.store.attachTask(recorded.event.id, existing)
        continue
      }

      if (mode === 'observe' && pendingSuggestions >= settings.maxPendingSuggestions) continue
      if (mode === 'observe'
        && settings.suggestionCooldownMinutes > 0
        && now.getTime() - lastSuggestionAt < settings.suggestionCooldownMinutes * 60_000) continue

      const routine = mode === 'active' && source.config.purpose !== 'reply'
      const task = this.tasks.create({
        title: event.taskTitle,
        origin: 'automation',
        presentation: routine ? 'routine' : 'task',
        status: mode === 'active' ? 'queued' : 'proposed',
        prompt: event.taskPrompt,
        visiblePrompt: routine ? event.summary : taskVisiblePrompt(source, event),
        contract: {
          objective: event.taskPrompt,
          deliverable: 'A concise assessment of whether the user should act, with the next safe step.',
          constraints: ['Use the source evidence and read-only connector calls.', 'Do not change external systems without approval.'],
          inputRefs: event.url === undefined ? [] : [event.url],
          sourceRefs: [event.matterKey, ...(event.url === undefined ? [] : [event.url])],
          acceptanceCriteria: ['States whether the user needs to act.', 'Cites the source event.', 'Proposes a next step without performing an external write.'],
          forbiddenActions: ['Sending messages', 'Creating or modifying external records', 'Deleting data'],
          risk: 'none',
          executionLane: 'background',
          expectedArtifacts: [],
        },
      })
      this.store.attachTask(recorded.event.id, task.id)
      if (mode === 'observe') {
        pendingSuggestions++
        lastSuggestionAt = now.getTime()
        nextLastSuggestion = now.toISOString()
      }
    }

    // Keep the restart boundary until the provider cursor has walked past it.
    // Until then, missed events remain durable history but do not create work.
    const reachedTo = cursor ?? lastEventAt
    const caughtUp = catchUpBefore === undefined
      || collected.length === 0
      || (reachedTo !== undefined && reachedTo >= catchUpBefore)
    this.store.saveState(source.id, {
      initialized: true,
      ...(cursor === undefined ? {} : { cursor }),
      ...(nextLastSuggestion === undefined ? {} : { lastSuggestionAt: nextLastSuggestion }),
      ...(catchUpBefore === undefined || caughtUp ? {} : { catchUpBefore }),
    })
    this.store.markChecked(source.id, lastEventAt)
  }

  /**
   * If a source has been idle for longer than the restart gap, freeze a
   * catch-up boundary for this pass. Older events stay in history but do not
   * create routine work; the boundary clears once the cursor passes it.
   */
  private withCatchUpBoundary(
    source: ConnectorSource,
    state: ConnectorSourceState,
    now: Date,
  ): ConnectorSourceState {
    if (state.initialized !== true || state.catchUpBefore !== undefined || source.lastCheckedAt === undefined) {
      return state
    }
    const lastCheckedAt = Date.parse(source.lastCheckedAt)
    const catchUpGapMs = Math.max(this.options.catchUpGapMs, source.config.pollSeconds * 2_000)
    if (!Number.isFinite(lastCheckedAt) || now.getTime() - lastCheckedAt < catchUpGapMs) {
      return state
    }
    const next = { ...state, catchUpBefore: now.toISOString() }
    this.store.saveState(source.id, next)
    return next
  }

  private async matchEvents(
    source: ConnectorSource,
    trigger: ConnectorTriggerPolicy,
    events: CollectedEvent[],
  ): Promise<Set<string>> {
    const matched = new Set<string>()
    const actors = new Set(trigger.actors.map((actor) => actor.toLocaleLowerCase()))
    const keywords = trigger.keywords.map((keyword) => keyword.toLocaleLowerCase())
    const semanticCandidates: CollectedEvent[] = []

    for (const event of events) {
      if (actors.size > 0 && (event.actor === undefined || !actors.has(event.actor.toLocaleLowerCase()))) continue
      const searchable = `${event.title}\n${event.text}\n${event.summary}`.toLocaleLowerCase()
      if (keywords.some((keyword) => searchable.includes(keyword))) {
        matched.add(event.eventKey)
        continue
      }
      if (trigger.mentionMe && event.mentionsMe) {
        matched.add(event.eventKey)
        continue
      }
      if (trigger.semantic !== undefined) {
        semanticCandidates.push(event)
        continue
      }
      if (keywords.length === 0 && !trigger.mentionMe) matched.add(event.eventKey)
    }

    if (semanticCandidates.length === 0) return matched
    const classifier = this.options.semanticClassifier
    if (classifier === undefined) throw new Error('Semantic connector triggers are unavailable')
    const semantic = trigger.semantic!
    const decisions = await classifier.classify({
      query: semantic.query,
      instruction: source.config.instruction ?? 'Tell me when this event is relevant.',
      events: semanticCandidates.map((event) => ({
        id: event.eventKey,
        provider: event.provider,
        title: event.title,
        text: event.text,
        summary: event.summary,
        ...(event.actor === undefined ? {} : { actor: event.actor }),
        mentionsMe: event.mentionsMe,
      })),
    })
    for (const decision of decisions) {
      if (decision.matches && decision.confidence >= semantic.minConfidence) matched.add(decision.id)
    }
    return matched
  }

  private pruneMissingGithubDefaults(connectors: ConnectorInstance[]): void {
    const ids = new Set(connectors.filter((connector) => connector.kind === 'github').map((connector) => connector.id))
    for (const source of this.store.list()) {
      if (source.config.kind !== 'github' || source.config.origin !== 'github-default') continue
      if (!ids.has(source.config.connectorId)) this.store.remove(source.id)
    }
  }

  private resolveConnector(connectors: ConnectorInstance[], input: ConnectorWatchRequest): ConnectorInstance {
    const ready = connectors.filter((connector) => connector.kind === input.provider && connector.status === 'ready')
    if (input.connectorId !== undefined) {
      const selected = ready.find((connector) => connector.id === input.connectorId)
      if (selected === undefined) throw new Error(`No ready ${input.provider} connector matches ${input.connectorId}`)
      return selected
    }
    if (ready.length === 1) return ready[0]!
    if (ready.length === 0) throw new Error(`Connect a ${input.provider} account before creating a watch`)
    throw new Error(`Choose one ${input.provider} connector: ${ready.map((connector) => `${connector.name} (${connector.id})`).join(', ')}`)
  }

  private async resolveDingtalkTarget(
    connector: ConnectorInstance,
    input: ConnectorWatchRequest,
  ): Promise<{ conversationId: string } | { userId: string }> {
    const target = input.target.trim()
    if (/^cid_[\w-]+$/iu.test(target)) return { conversationId: target }
    if (target.toLocaleLowerCase().startsWith('user:')) return { userId: target.slice(5).trim() }

    const listed = await this.read(connector, 'dingtalk.chatList', { limit: 100 })
    const groups = recordsFrom(listed, ['chats', 'items'])
    const normalized = target.toLocaleLowerCase()
    const exact = groups.filter((group) => text(group.name)?.toLocaleLowerCase() === normalized)
    const partial = groups.filter((group) => text(group.name)?.toLocaleLowerCase().includes(normalized))
    const candidates = exact.length > 0 ? exact : partial
    if (candidates.length === 1) {
      const id = text(candidates[0]!.openConversationId ?? candidates[0]!.conversationId)
      if (id !== undefined) return { conversationId: id }
    }
    if (candidates.length > 1) throw new Error('The DingTalk target matches more than one conversation; send the conversation ID')

    const searched = await this.read(connector, 'dingtalk.chatSearch', { query: target, limit: 50 })
    const conversations = new Set<string>()
    for (const item of recordsFrom(searched, ['messages', 'items'])) {
      const id = text(item.conversationId ?? item.openConversationId ?? item.groupId ?? item.chatId)
      if (id !== undefined) conversations.add(id)
    }
    if (conversations.size === 1) return { conversationId: [...conversations][0]! }
    if (conversations.size > 1) throw new Error('The DingTalk target matches more than one conversation; send the conversation ID')

    const contacts = await this.read(connector, 'dingtalk.contactSearch', { query: target })
    const users = new Set<string>()
    for (const item of recordsFrom(contacts, ['users', 'items'])) {
      const id = text(item.userId ?? item.openDingTalkId ?? item.id)
      if (id !== undefined) users.add(id)
    }
    if (users.size === 1) return { userId: [...users][0]! }
    if (users.size > 1) throw new Error('The DingTalk target matches more than one person; send the user ID')
    throw new Error('I could not resolve that DingTalk conversation. Send its conversation ID, or use user:<id> for a direct chat.')
  }

  private async collect(source: ConnectorSource, connector: ConnectorInstance): Promise<CollectedEvent[]> {
    const eventSource = this.connectors.eventSource(source.config.kind)
    if (eventSource === undefined) throw new Error(`No connector event source is available for ${source.config.kind}`)
    const cursor = this.store.state(source.id).cursor
    return eventSource.collect({
      source,
      connector,
      ...(cursor === undefined ? {} : { cursor }),
      read: (capability, args) => this.read(connector, capability, args),
      identity: () => this.identityFor(connector),
    })
  }

  private cursorFor(source: ConnectorSource, events: readonly CollectedEvent[], previous: string | undefined): string | undefined {
    const eventSource = this.connectors.eventSource(source.config.kind)
    if (eventSource === undefined) throw new Error(`No connector event source is available for ${source.config.kind}`)
    return eventSource.cursorFor(events, previous)
  }

  private async read(connector: ConnectorInstance, capability: string, args: Record<string, unknown>): Promise<unknown> {
    const result = await this.connectors.callRead({ connectorId: connector.id, capability, arguments: args })
    if (result.kind !== 'result') throw new Error(result.message)
    return result.value
  }

  private async identityFor(connector: ConnectorInstance): Promise<ConnectorIdentity | undefined> {
    if (this.connectorIdentities.has(connector.id)) return this.connectorIdentities.get(connector.id)
    if (this.connectors.identity === undefined) {
      throw new Error('This connector cannot resolve the connected account identity for mention matching')
    }
    const identity = await this.connectors.identity(connector.id)
    this.connectorIdentities.set(connector.id, identity)
    return identity
  }
}

function taskVisiblePrompt(source: ConnectorSource, event: CollectedEvent): string {
  const facts = event.summary
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .slice(0, 6)
    .map((line) => `- ${line}`)
    .join('\n')
  return [
    `${source.name} found something that may need attention.`,
    facts,
    'Barn will assess whether action is needed and keep external changes behind approval.',
  ].filter((part) => part.length > 0).join('\n\n')
}

function triggerPolicyFor(config: ConnectorSourceConfig): ConnectorTriggerPolicy {
  const legacyActors = config.kind === 'github' ? config.actors ?? [] : []
  const legacyKeywords = config.kind === 'dingtalk' ? config.keywords : []
  return {
    actors: config.trigger?.actors.length ? config.trigger.actors : legacyActors,
    keywords: config.trigger?.keywords.length ? config.trigger.keywords : legacyKeywords,
    mentionMe: config.trigger?.mentionMe === true,
    ...(config.trigger?.semantic === undefined ? {} : { semantic: config.trigger.semantic }),
  }
}

function sortEvents(events: readonly CollectedEvent[], direction: 'asc' | 'desc'): CollectedEvent[] {
  const sorted = events.toSorted((left, right) => {
    const leftTime = Date.parse(left.occurredAt)
    const rightTime = Date.parse(right.occurredAt)
    if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) {
      return leftTime - rightTime
    }
    return left.occurredAt.localeCompare(right.occurredAt) || left.eventKey.localeCompare(right.eventKey)
  })
  return direction === 'asc' ? sorted : sorted.toReversed()
}

async function runBounded<T>(items: readonly T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (true) {
      const index = next++
      if (index >= items.length) return
      await run(items[index]!)
    }
  })
  await Promise.all(workers)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
