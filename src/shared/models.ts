import type { WorkspaceDiffLine } from './line-diff'

export type CustomProviderApi =
  | 'openai-completions'
  | 'openai-responses'
  | 'anthropic-messages'

export type ModelInput = 'text' | 'image'

export const REASONING_EFFORTS = [
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const

export type ReasoningEffort = typeof REASONING_EFFORTS[number]

/** Resolve a saved effort against the capabilities of one concrete model. */
export function resolveReasoningEffort(
  preferred: ReasoningEffort | undefined,
  supported: readonly ReasoningEffort[],
): ReasoningEffort | undefined {
  if (supported.length === 0) return undefined
  if (preferred !== undefined && supported.includes(preferred)) return preferred
  const mediumIndex = REASONING_EFFORTS.indexOf('medium')
  for (let index = mediumIndex; index < REASONING_EFFORTS.length; index += 1) {
    const candidate = REASONING_EFFORTS[index]
    if (candidate !== undefined && supported.includes(candidate)) return candidate
  }
  for (let index = mediumIndex - 1; index >= 0; index -= 1) {
    const candidate = REASONING_EFFORTS[index]
    if (candidate !== undefined && supported.includes(candidate)) return candidate
  }
  return supported[0]
}

export interface ModelDescriptor {
  id: string
  name: string
  providerId: string
  api: string
  reasoning: boolean
  reasoningEfforts: ReasoningEffort[]
  contextWindow: number
  maxTokens: number
  input: ModelInput[]
}

export interface ModelProviderSummary {
  id: string
  name: string
  baseUrl?: string
  kind: 'builtin' | 'custom'
  configured: boolean
  authSource?: string
  modelCount: number
}

export interface ModelSelection {
  providerId: string
  modelId: string
}

export interface CustomModelConfig {
  id: string
  name: string
  contextWindow: number
  maxTokens: number
  reasoning: boolean
  reasoningEfforts: ReasoningEffort[]
  input: ModelInput[]
}

export interface CustomProviderConfig {
  id: string
  name: string
  baseUrl: string
  api: CustomProviderApi
  models: CustomModelConfig[]
}

export interface ModelSettings {
  version: 1
  defaultModel?: ModelSelection | undefined
  defaultReasoningEffort?: ReasoningEffort | undefined
  customProviders: CustomProviderConfig[]
}

export interface ModelConfigSnapshot {
  providers: ModelProviderSummary[]
  defaultModel?: ModelSelection | undefined
  defaultReasoningEffort?: ReasoningEffort | undefined
  modelSettingsVersion: 1
}

export interface SaveCredentialInput {
  providerId: string
  apiKey: string
}

export interface SetDefaultModelInput {
  providerId: string
  modelId: string
  reasoningEffort?: ReasoningEffort | undefined
}

export interface DeleteCustomProviderInput {
  providerId: string
}

export interface ModelTestInput {
  providerId: string
  modelId: string
}

export interface CustomProviderTestInput {
  provider: CustomProviderConfig
  apiKey?: string
  modelId: string
}

export interface ModelTestResult {
  ok: boolean
  latencyMs: number
  text?: string
  error?: string
  errorKind?: 'network' | 'authentication' | 'endpoint' | 'model' | 'timeout' | 'provider'
  providerName?: string
  protocol?: CustomProviderApi
  baseUrl?: string
  modelId?: string
}

export interface ModelBridge {
  getSnapshot(): Promise<ModelConfigSnapshot>
  getConfiguredModels(): Promise<ModelDescriptor[]>
  getModels(providerId: string): Promise<ModelDescriptor[]>
  saveCredential(input: SaveCredentialInput): Promise<ModelConfigSnapshot>
  deleteCredential(providerId: string): Promise<ModelConfigSnapshot>
  setDefault(input: SetDefaultModelInput): Promise<ModelConfigSnapshot>
  saveCustomProvider(input: CustomProviderConfig): Promise<ModelConfigSnapshot>
  deleteCustomProvider(input: DeleteCustomProviderInput): Promise<ModelConfigSnapshot>
  testModel(input: ModelTestInput): Promise<ModelTestResult>
  testCustomProvider(input: CustomProviderTestInput): Promise<ModelTestResult>
}

export type ConnectorFieldType = 'text' | 'password' | 'url' | 'number' | 'boolean'

export interface ConnectorSetupField {
  key: string
  label: string
  type: ConnectorFieldType
  required: boolean
  placeholder?: string
  defaultValue?: string | number | boolean
}

export interface ConnectorCapabilityDefinition {
  id: string
  name: string
  description: string
  risk: 'read' | 'external-write'
  requiresApproval?: boolean
  approval?: ConnectorApprovalDefinition
  inputSchema?: unknown
}

/** Optional human-readable framing for approval-backed connector effects. */
export interface ConnectorApprovalDefinition {
  title?: string
  summary?: string
  detailsTemplate?: string
}
export interface ConnectorDefinition {
  kind: string
  name: string
  description: string
  icon: 'github' | 'mail' | 'message-circle'
  configFields: ConnectorSetupField[]
  credentialFields: ConnectorSetupField[]
  capabilities: ConnectorCapabilityDefinition[]
  helpUrl?: string
  hideConnectionName?: boolean
}

export type ConnectorConfigValue = string | number | boolean
export type ConnectorConfig = Record<string, ConnectorConfigValue>

export type ConnectorStatus = 'ready' | 'needs_setup' | 'disabled' | 'error'

export interface ConnectorInstance {
  id: string
  kind: string
  name: string
  enabled: boolean
  configured: boolean
  status: ConnectorStatus
  config: ConnectorConfig
  capabilities: ConnectorCapabilityDefinition[]
  lastError?: string
  createdAt: string
  updatedAt: string
}

/** Non-secret provider identity used to recognize mentions directed at the connected user. */
export interface ConnectorIdentity {
  id?: string
  name?: string
  aliases?: string[]
}

export interface ConnectorMention {
  id?: string
  name: string
  isSelf: boolean
}

export interface CreateConnectorInput {
  kind: string
  name: string
  config: ConnectorConfig
}

export interface UpdateConnectorInput {
  name?: string
  config?: ConnectorConfig
  enabled?: boolean
}

export interface SaveConnectorCredentialsInput {
  connectorId: string
  values: Record<string, string>
  replace?: boolean
}

export interface ConnectorTestResult {
  ok: boolean
  message: string
  latencyMs?: number
}

export interface ConnectorCallInput {
  connectorId: string
  capability: string
  arguments: Record<string, unknown>
}

export type ConnectorCallResult =
  | { kind: 'result'; value: unknown }
  | {
      kind: 'action'
      actionId: string
      status: 'pending_approval' | 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown_effect'
      message: string
    }

export interface ConnectorActionSummary {
  id: string
  taskId?: string
  title: string
  summary: string
  details?: string
  status: 'pending_approval' | 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown_effect'
  attempts: number
  lastError?: string
  createdAt: string
  updatedAt: string
  completedAt?: string
}

export interface DingTalkRuntimeStatus {
  installed: boolean
  authenticated: boolean
  version?: string
  organization?: string
  userId?: string
  userName?: string
  message?: string
}

export interface DingTalkBridge {
  status(): Promise<DingTalkRuntimeStatus>
  install(): Promise<DingTalkRuntimeStatus>
  login(): Promise<DingTalkRuntimeStatus>
  logout(): Promise<void>
}

export interface ConnectorBridge {
  listDefinitions(): Promise<ConnectorDefinition[]>
  list(): Promise<ConnectorInstance[]>
  create(input: CreateConnectorInput): Promise<ConnectorInstance>
  update(connectorId: string, input: UpdateConnectorInput): Promise<ConnectorInstance>
  remove(connectorId: string): Promise<void>
  saveCredentials(input: SaveConnectorCredentialsInput): Promise<ConnectorInstance>
  test(connectorId: string): Promise<ConnectorTestResult>
  call(input: ConnectorCallInput): Promise<ConnectorCallResult>
  listActions(): Promise<ConnectorActionSummary[]>
  retryAction(actionId: string): Promise<ConnectorActionSummary>
  cancelAction(actionId: string): Promise<ConnectorActionSummary>
}

export type SkillSource = 'system' | 'custom' | 'local'

export type SkillProvider = 'barn' | 'codex' | 'agents' | 'claude' | 'plugin' | 'workspace' | 'custom'

export interface SkillFileSummary {
  path: string
  size: number
  mediaType: string
}

export interface SkillSummary {
  id: string
  name: string
  description: string
  source: SkillSource
  enabled: boolean
  updatedAt: string
  provider: SkillProvider
  providerLabel: string
  editable: boolean
  fileCount: number
  location?: string
}

export interface SkillDetail extends SkillSummary {
  instructions: string
  files: SkillFileSummary[]
}

export interface SkillFileContent {
  path: string
  size: number
  mediaType: string
  text?: string
  truncated: boolean
  binary: boolean
}

export interface SkillDiscoveryRoot {
  id: string
  label: string
  provider: SkillProvider
  path: string
  available: boolean
  skillCount: number
  error?: string
}

export interface SkillDiscoveryStatus {
  scannedAt?: string
  revision: string
  roots: SkillDiscoveryRoot[]
  warnings: string[]
}

export interface SkillCatalogSnapshot {
  skills: SkillSummary[]
  discovery: SkillDiscoveryStatus
}

export interface CreateSkillInput {
  name: string
  description: string
  instructions: string
}

export interface UpdateSkillInput {
  name?: string
  description?: string
  instructions?: string
}

export type SkillLiveEvent =
  | {
    type: 'skill.updated'
    skill: SkillSummary
  }
  | {
    type: 'skills.changed'
    revision: string
  }

export interface SkillBridge {
  list(): Promise<SkillSummary[]>
  get(skillId: string): Promise<SkillDetail>
  refresh(): Promise<SkillCatalogSnapshot>
  discovery(): Promise<SkillDiscoveryStatus>
  readFile(skillId: string, path: string): Promise<SkillFileContent>
  create(input: CreateSkillInput): Promise<SkillDetail>
  update(skillId: string, input: UpdateSkillInput): Promise<SkillDetail>
  setEnabled(skillId: string, enabled: boolean): Promise<SkillDetail>
  remove(skillId: string): Promise<void>
  onEvent(listener: (event: SkillLiveEvent) => void): () => void
}

export type VisibleMessageRole = 'user' | 'assistant' | 'system'

/** The single user-visible Assistant history. Session IDs never define this identity. */
export interface PrincipalThread {
  id: string
  lastVisibleSeq: number
  createdAt: string
  updatedAt: string
}

export type VisibleResultCardKind = 'file' | 'link' | 'task' | 'map'

export interface VisibleResultCardImage {
  dataUrl: string
  alt: string
}

/** Structured, allowlisted content that may accompany one assistant turn. */
export interface VisibleResultCard {
  version: 1
  kind: VisibleResultCardKind
  title: string
  description?: string
  provider?: string
  meta?: string
  status?: string
  href?: string
  filePath?: string
  fileAction?: 'created' | 'updated'
  image?: VisibleResultCardImage
}

export type VisibleTaskRefRole = 'created' | 'mentioned' | 'result'

/** A Task named by one visible message. The Task row remains the canonical status source. */
export interface VisibleTaskRef {
  taskId: string
  title?: string
  role: VisibleTaskRefRole
}

export interface VisibleMessage {
  id: string
  threadId: string
  seq: number
  role: VisibleMessageRole
  content: unknown
  metadata: Record<string, unknown>
  sourceRefs: string[]
  clientMessageId?: string
  createdAt: string
}

export interface AppendVisibleMessageInput {
  clientMessageId?: string
  role: VisibleMessageRole
  content: unknown
  metadata?: Record<string, unknown>
  sourceRefs?: string[]
}

export interface PrincipalThreadSnapshot {
  thread: PrincipalThread
  messages: VisibleMessage[]
}

export type ThreadLiveEvent = {
  type: 'thread.message-appended'
  message: VisibleMessage
}

export interface ThreadBridge {
  getSnapshot(): Promise<PrincipalThreadSnapshot>
  listMessages(options?: { afterSeq?: number; limit?: number }): Promise<VisibleMessage[]>
  appendMessage(input: AppendVisibleMessageInput): Promise<VisibleMessage>
  onEvent(listener: (event: ThreadLiveEvent) => void): () => void
}


export type RouterRequestStatus = 'queued' | 'routing' | 'completed' | 'failed' | 'cancelled'
export type RouterDecisionKind =
  | 'reply'
  | 'clarify'
  | 'create_task'
  | 'create_tasks'
  | 'update_task'
  | 'cancel_task'
  | 'answer_task'

/** Durable admission of one user message into the serial Router lane. */
export interface RouterRequest {
  id: string
  threadId: string
  userMessageId: string
  sequence: number
  priority: number
  status: RouterRequestStatus
  attemptCount: number
  decisionKind?: RouterDecisionKind
  taskId?: string
  replyMessageId?: string
  error?: string
  createdAt: string
  updatedAt: string
  startedAt?: string
  finishedAt?: string
}

export interface RouterSubmitInput {
  text: string
  clientMessageId?: string
  priority?: number
  attachments?: AttachmentDescriptor[]
  workingDirectory?: string
  locale?: 'en' | 'zh-CN'
}

export interface RouterSubmitResult {
  request: RouterRequest
  userMessage: VisibleMessage
}

export interface RouterSnapshot {
  requests: RouterRequest[]
  activeRequest?: RouterRequest
  queuedCount: number
}

export type RouterLiveEvent =
  | { type: 'router.request-updated'; request: RouterRequest }
  | { type: 'router.execution-started'; requestId: string; executionSessionId: string }
  | { type: 'router.execution-finished'; requestId: string }

export interface RouterBridge {
  submit(input: RouterSubmitInput): Promise<RouterSubmitResult>
  getSnapshot(): Promise<RouterSnapshot>
  cancel(requestId: string): Promise<RouterRequest>
  onEvent(listener: (event: RouterLiveEvent) => void): () => void
}

/** Host-only projection controls for a model execution. */
export interface AgentPromptOptions {
  projectUserMessage?: boolean
  /** Send the prompt to the model without appending a second user event to the Session. */
  recordUserMessage?: boolean
  /** Source identity recorded on the user-side Session event. Task launches record Router as the source. */
  userActorRole?: 'router' | 'worker'
  /** Source identity recorded on assistant Session events for this prompt. */
  assistantActorRole?: 'router' | 'worker'
  /** Durable Task that owns this run. Host tools use it to bind approvals and effects. */
  taskId?: string
  includeMemory?: boolean
  visibleMetadata?: Record<string, unknown>
  clientMessageIdPrefix?: string
  visibleActivity?: boolean
  projectAssistantMessage?: boolean
  toolPolicy?: 'default' | 'none'
}

export type DelegationAction = 'answer' | 'clarify' | 'task'
export type DelegationRisk = 'none' | 'local_write' | 'external_write' | 'destructive'

export type FileMutationPolicy = 'read-only' | 'in-place' | 'new-file' | 'unspecified'

export interface TaskIntent {
  /** The user's original request. Derived planning cannot override this. */
  verbatimRequest: string
  resolvedGoal: string
  assumptions: string[]
  scopeMarkers: string[]
  fileMutationPolicy: FileMutationPolicy
}

export interface TaskContract {
  intent?: TaskIntent
  objective: string
  deliverable: string
  constraints: string[]
  inputRefs: string[]
  sourceRefs: string[]
  acceptanceCriteria: string[]
  forbiddenActions: string[]
  risk: DelegationRisk
  deadline?: string
  executionLane: 'interactive' | 'background' | 'scheduled'
  expectedArtifacts: string[]
}

export interface DelegationInput {
  text: string
  attachmentNames?: string[]
  hasWorkingDirectory?: boolean
}

export interface DelegationDecision {
  action: DelegationAction
  confidence: number
  complexity: 'low' | 'medium' | 'high'
  risk: DelegationRisk
  requiredCapabilities: string[]
  missingInformation: string[]
  rationaleCodes: string[]
  taskContract?: TaskContract
}

export interface DelegationBridge {
  classify(input: DelegationInput): Promise<DelegationDecision>
}

export type TaskStatus = 'proposed' | 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled'
export type TaskOrigin = 'user' | 'automation'
export type TaskPresentation = 'task' | 'routine'
export type TaskWaitingReason = 'input' | 'approval' | 'review'
export type TaskOutcome = 'completed' | 'needs_input' | 'needs_review' | 'failed' | 'cancelled'
export type TaskProgressPhase =
  | 'queued'
  | 'starting'
  | 'thinking'
  | 'tool'
  | 'responding'
  | 'waiting'
  | 'finishing'
  | 'completed'
  | 'failed'
  | 'cancelled'

/** Host-normalized progress for one Task. Raw Worker reasoning never crosses this boundary. */
export interface TaskProgressSnapshot {
  taskId: string
  status: TaskStatus
  phase: TaskProgressPhase
  toolName?: string
  detail?: string
  startedAt?: string
  updatedAt: string
}

export interface RoutineCardDraft {
  /** Short, user-facing description of the action the routine card offers. */
  title: string
  /** Complete request staged into the composer when the card is chosen. */
  prompt: string
}

export interface TaskResultEnvelope {
  outcome: TaskOutcome
  summary: string
  artifacts: string[]
  evidenceRefs: string[]
  limitations: string[]
  externalEffectReceipts: string[]
  routine?: RoutineCardDraft
}
export type RoutineRecurrence = 'none' | 'daily' | 'weekdays' | 'weekly'

/** Durable user-facing work, independent of any one Session used to execute it. */
export interface Task {
  id: string
  title: string
  status: TaskStatus
  origin: TaskOrigin
  presentation?: TaskPresentation
  sessionId?: string
  /** Durable context lane shared by related Tasks. Tasks in one lane reuse one Session. */
  affinityKey?: string
  /** The Task whose context this Task continues. */
  continuedFromTaskId?: string
  approvalId?: string
  contract?: TaskContract
  result?: TaskResultEnvelope
  prompt?: string
  visiblePrompt?: string
  kind?: 'work' | 'reminder'
  scheduledFor?: string
  recurrence?: RoutineRecurrence
  timezone?: string
  workingDirectory?: string
  attachments?: AttachmentDescriptor[]
  waitingReason?: TaskWaitingReason
  detail?: string
  createdAt: string
  updatedAt: string
  startedAt?: string
  finishedAt?: string
}

export interface CreateTaskInput {
  title: string
  origin: TaskOrigin
  presentation?: TaskPresentation
  status?: 'proposed' | 'queued'
  sessionId?: string
  affinityKey?: string
  continuedFromTaskId?: string
  contract?: TaskContract
  prompt?: string
  visiblePrompt?: string
  kind?: 'work' | 'reminder'
  scheduledFor?: string
  recurrence?: RoutineRecurrence
  timezone?: string
  workingDirectory?: string
  attachments?: AttachmentDescriptor[]
}

export interface TaskStatusUpdate {
  status: TaskStatus
  waitingReason?: TaskWaitingReason
  detail?: string
}

export interface UpdateRoutineInput {
  title: string
  text: string
  scheduledFor: string
  recurrence: RoutineRecurrence
  timezone: string
}

export type TaskLiveEvent =
  | {
      type: 'task.updated'
      task: Task
    }
  | {
      type: 'task.progress'
      progress: TaskProgressSnapshot
    }

export interface TaskContinuationResult {
  task: Task
  delivery: 'worker' | 'router'
  replyMessageId?: string
}

export interface TaskBridge {
  list(): Promise<Task[]>
  listProgress(): Promise<TaskProgressSnapshot[]>
  get(taskId: string): Promise<Task>
  create(input: CreateTaskInput): Promise<Task>
  updateStatus(taskId: string, update: TaskStatusUpdate): Promise<Task>
  updatePrompt(taskId: string, prompt: string): Promise<Task>
  assignSession(taskId: string, sessionId: string | null): Promise<Task>
  continueTask(taskId: string, text: string, attachments?: AttachmentDescriptor[]): Promise<TaskContinuationResult>
  onEvent(listener: (event: TaskLiveEvent) => void): () => void
}

export type LocalSourceKind = 'file-watch' | 'schedule'
export type AutomationMode = 'observe' | 'active'

export interface AutomationSettings {
  mode: AutomationMode
  maxPendingSuggestions: number
  suggestionCooldownMinutes: number
}

export interface FileWatchSourceConfig {
  kind: 'file-watch'
  path: string
  recursive: boolean
  maxDepth: number
}

export interface ScheduleSourceConfig {
  kind: 'schedule'
  intervalMinutes: number
  title: string
  prompt: string
}

export type LocalSourceConfig = FileWatchSourceConfig | ScheduleSourceConfig

export interface LocalSource {
  id: string
  name: string
  enabled: boolean
  config: LocalSourceConfig
  lastError?: string
  createdAt: string
  updatedAt: string
}

export type CreateLocalSourceInput =
  | { name: string; config: FileWatchSourceConfig }
  | { name: string; config: ScheduleSourceConfig }

export interface LocalSourceBridge {
  getAutomationSettings(): Promise<AutomationSettings>
  setAutomationSettings(settings: AutomationSettings): Promise<AutomationSettings>
  list(): Promise<LocalSource[]>
  create(input: CreateLocalSourceInput): Promise<LocalSource>
  setEnabled(sourceId: string, enabled: boolean): Promise<LocalSource>
  remove(sourceId: string): Promise<void>
  chooseDirectory(): Promise<string | undefined>
  pollNow(): Promise<void>
}

export type ConnectorSourceKind = 'github' | 'dingtalk'
export type ConnectorSourceEventKind =
  | 'github_issue'
  | 'github_pull_request'
  | 'dingtalk_message'
  | 'dingtalk_todo'

export type ConnectorWatchPurpose = 'analysis' | 'reply'
export type ConnectorSourceOrigin = 'github-default' | 'router'

export interface ConnectorSemanticFilter {
  /** Natural-language relevance description evaluated by the configured model. */
  query: string
  minConfidence: number
}

/** Provider-independent event matching rules. Signals combine with OR after actor scoping. */
export interface ConnectorTriggerPolicy {
  actors: string[]
  keywords: string[]
  mentionMe: boolean
  semantic?: ConnectorSemanticFilter
}

export interface GithubConnectorSourceConfig {
  kind: 'github'
  connectorId: string
  scope?: 'repository' | 'bound-user'
  owner?: string
  repo?: string
  actors?: string[]
  trigger?: ConnectorTriggerPolicy
  events: Array<'issues' | 'pullRequests'>
  pollSeconds: number
  origin?: ConnectorSourceOrigin
  purpose?: ConnectorWatchPurpose
  instruction?: string
  mode?: 'observe' | 'active'
}

export interface DingtalkConnectorSourceConfig {
  kind: 'dingtalk'
  connectorId: string
  conversationId?: string
  userId?: string
  targetLabel?: string
  keywords: string[]
  trigger?: ConnectorTriggerPolicy
  events: Array<'messages' | 'todos'>
  pollSeconds: number
  origin?: ConnectorSourceOrigin
  purpose?: ConnectorWatchPurpose
  instruction?: string
  mode?: 'observe' | 'active'
}

export type ConnectorSourceConfig = GithubConnectorSourceConfig | DingtalkConnectorSourceConfig

export interface ConnectorSource {
  id: string
  name: string
  enabled: boolean
  config: ConnectorSourceConfig
  lastError?: string
  lastCheckedAt?: string
  lastEventAt?: string
  createdAt: string
  updatedAt: string
}

export interface CreateConnectorSourceInput {
  name: string
  config: ConnectorSourceConfig
}

export interface ConnectorSourceEvent {
  id: string
  sourceId: string
  kind: ConnectorSourceEventKind
  title: string
  summary: string
  url?: string
  matterKey: string
  taskId?: string
  occurredAt: string
  createdAt: string
}

export interface ConnectorSourceBridge {
  list(): Promise<ConnectorSource[]>
  listEvents(sourceId?: string, limit?: number): Promise<ConnectorSourceEvent[]>
  create(input: CreateConnectorSourceInput): Promise<ConnectorSource>
  setEnabled(sourceId: string, enabled: boolean): Promise<ConnectorSource>
  remove(sourceId: string): Promise<void>
  pollNow(): Promise<void>
}

export interface RoutineNotification {
  id: string
  taskId: string
  sourceLabel: string
  provider: string
  /** The concise next action this routine offers the user. */
  title: string
  /** The original source message the routine is based on. */
  quote: string
  /** A complete request the user can stage in the composer. */
  prompt?: string
  url?: string
  outcome: 'completed' | 'partial' | 'blocked' | 'failed' | 'cancelled' | 'needs_input' | 'needs_review'
  createdAt: string
  acknowledgedAt?: string
}

export type RoutineLiveEvent = {
  type: 'routine.created' | 'routine.dismissed'
  notification: RoutineNotification
  total: number
}

export interface RoutineNotificationCursor {
  createdAt: string
  id: string
}

export interface RoutineNotificationPage {
  items: RoutineNotification[]
  total: number
}

export interface RoutineNotificationBridge {
  list(options?: {
    limit?: number
    before?: RoutineNotificationCursor
  }): Promise<RoutineNotificationPage>
  acknowledge(id: string): Promise<RoutineNotification>
  onEvent(listener: (event: RoutineLiveEvent) => void): () => void
}

export type MemoryScope = 'global' | 'workspace'
export type MemoryKind = 'preference' | 'fact' | 'procedure' | 'decision' | 'project'
export type MemoryStatus = 'candidate' | 'active' | 'archived' | 'superseded' | 'rejected'
export type MemorySourceAuthority = 'explicit' | 'verified' | 'observed' | 'inferred'
export type MemoryDocumentName = 'memory' | 'user'

export interface MemoryEntry {
  id: string
  key: string
  scope: MemoryScope
  kind: MemoryKind
  title: string
  content: string
  tags: string[]
  pinned: boolean
  confidence: number
  sourceSessionIds: string[]
  sourceRefs: string[]
  sourceAuthority: MemorySourceAuthority
  status: MemoryStatus
  version: number
  lastConfirmedAt?: string
  validUntil?: string
  supersedesId?: string
  createdAt: string
  updatedAt: string
  lastUsedAt?: string
  useCount: number
}

export interface MemorySettings {
  enabled: boolean
  useMemories: boolean
  generateMemories: boolean
  idleMinutes: number
  maxEntries: number
  memoryCharLimit: number
  userCharLimit: number
}

export interface MemoryDocument {
  name: MemoryDocumentName
  content: string
  charLimit: number
  version: number
  updatedAt?: string
}

export interface MemoryDocumentRevision {
  name: MemoryDocumentName
  version: number
  content: string
  archivedAt: string
}

export interface MemorySessionControls {
  useMemories: boolean
  generateMemories: boolean
}

export interface MemoryExtractionCandidate {
  sessionId: string
  workingDirectory?: string
  lastSeq: number
  updatedAt: string
}

export interface MemoryExtractionState {
  sessionId: string
  lastProcessedSeq: number
  lastProcessedAt?: string
  lastError?: string
  attempts: number
  nextAttemptAt?: string
}

export interface MemorySaveInput {
  kind: MemoryKind
  scope: MemoryScope
  workspacePath?: string
  title: string
  content: string
  tags?: string[]
  key?: string
  pinned?: boolean
  confidence?: number
  sourceSessionId?: string
  sourceRefs?: string[]
  sourceAuthority?: MemorySourceAuthority
  status?: MemoryStatus
  validUntil?: string
  expectedVersion?: number
}

export interface MemoryUpdateInput {
  id: string
  expectedVersion: number
  title?: string
  content?: string
  tags?: string[]
  pinned?: boolean
  confidence?: number
  validUntil?: string | null
}

export interface MemoryBridge {
  getSettings(): Promise<MemorySettings>
  setSettings(settings: Partial<MemorySettings>): Promise<MemorySettings>
  getDocument(name: MemoryDocumentName): Promise<MemoryDocument>
  saveDocument(name: MemoryDocumentName, content: string, expectedVersion?: number): Promise<MemoryDocument>
  listDocumentRevisions(name: MemoryDocumentName): Promise<MemoryDocumentRevision[]>
  list(): Promise<MemoryEntry[]>
  update(input: MemoryUpdateInput): Promise<MemoryEntry>
  delete(id: string): Promise<void>
  setPinned(id: string, pinned: boolean): Promise<MemoryEntry>
  listCandidates(): Promise<MemoryEntry[]>
  confirm(id: string): Promise<MemoryEntry>
  reject(id: string): Promise<MemoryEntry>
  getSessionControls(sessionId: string): Promise<MemorySessionControls>
  setSessionControls(sessionId: string, controls: Partial<MemorySessionControls>): Promise<MemorySessionControls>
}

export interface TerminalCreateInput {
  terminalId: string
  workingDirectory?: string | undefined
  cols: number
  rows: number
}

export interface TerminalSessionInfo {
  terminalId: string
  shell: string
  cwd: string
}

export interface TerminalDataEvent {
  terminalId: string
  data: string
}

export interface TerminalExitEvent {
  terminalId: string
  exitCode: number
  signal?: number | undefined
}

export interface TerminalBridge {
  create(input: TerminalCreateInput): Promise<TerminalSessionInfo>
  write(terminalId: string, data: string): Promise<void>
  resize(terminalId: string, cols: number, rows: number): Promise<void>
  dispose(terminalId: string): Promise<void>
  onData(listener: (event: TerminalDataEvent) => void): () => void
  onExit(listener: (event: TerminalExitEvent) => void): () => void
}

export interface DiagnosticsSnapshot {
  appVersion: string
  platform: NodeJS.Platform
  arch: string
  electronVersion: string
  nodeVersion: string
  schemaVersion: number
  stateDirectory: string
  retentionDays: number
  lastMaintenanceAt?: string
  counts: {
    sessions: number
    tasks: number
    approvalsPending: number
    actionsActive: number
    localSources: number
    connectors: number
    memoryEntries: number
    sessionRuntimes: number
  }
  /** Read-only runtime identity for local diagnostics; never process PIDs or env. */
  sessionRuntimeDetails: SessionRuntimeSnapshot[]
  automationMode: 'observe' | 'active'
  browser: {
    open: boolean
    tabs: number
    downloads: number
  }
  agentComputer: {
    providers: AgentComputerProviderCapability[]
  }
  shell: {
    available: boolean
    backend: string
    reason?: string
  }
}

export interface DiagnosticsBridge {
  get(): Promise<DiagnosticsSnapshot>
  setRetentionDays(days: number): Promise<number>
  runMaintenance(): Promise<{ cutoff: string; actionEvents: number; sourceEvents: number; approvals: number }>
}

export type AccessMode = 'recommended' | 'full'
export type PermissionKind = 'local-read' | 'workspace-write' | 'external-read' | 'external-write' | 'destructive'
export type PermissionMode = 'allow' | 'ask' | 'deny'
export type ApprovalStatus = 'pending' | 'approved' | 'denied'

export interface PermissionPolicy {
  localRead: PermissionMode
  workspaceWrite: PermissionMode
  externalRead: PermissionMode
  externalWrite: PermissionMode
  destructive: PermissionMode
}

export interface PermissionRequestInput {
  kind: PermissionKind
  title: string
  summary: string
  details?: string
  taskId?: string
}

export interface ApprovalRequest {
  id: string
  kind: PermissionKind
  title: string
  summary: string
  details?: string
  taskId?: string
  status: ApprovalStatus
  createdAt: string
  resolvedAt?: string
}

export type PermissionOutcome =
  | { decision: 'allowed' }
  | { decision: 'denied'; reason: string }
  | { decision: 'approval_required'; approval: ApprovalRequest }

export interface PermissionBridge {
  getAccessMode(): Promise<AccessMode>
  setAccessMode(mode: AccessMode): Promise<AccessMode>
  getPolicy(): Promise<PermissionPolicy>
  setPolicy(policy: PermissionPolicy): Promise<PermissionPolicy>
  request(input: PermissionRequestInput): Promise<PermissionOutcome>
}

export interface ApprovalBridge {
  listPending(): Promise<ApprovalRequest[]>
  onChange(listener: (approval: ApprovalRequest) => void): () => void
  get(approvalId: string): Promise<ApprovalRequest>
  resolve(approvalId: string, decision: 'approved' | 'denied'): Promise<ApprovalRequest>
}

export interface SessionSummary {
  id: string
  title: string
  status: 'idle' | 'running' | 'failed'
  hasUnreadResult: boolean
  pinned: boolean
  archivedAt?: string
  workingDirectory?: string
  parentSessionId?: string
  createdAt: string
  updatedAt: string
}

export interface SessionTimelineEvent {
  sessionId: string
  seq: number
  eventId: string
  type: string
  data: unknown
  actor: {
    kind: 'user' | 'agent' | 'system'
    id: string
  }
  createdAt: string
}

export type SessionLiveEvent =
  | {
      type: 'assistant.delta'
      sessionId: string
      runId: string
      delta: string
      actorRole?: 'router' | 'worker'
    }
  | {
      type: 'assistant.thinking'
      sessionId: string
      runId: string
      delta: string
      actorRole?: 'router' | 'worker'
    }
  | {
      type: 'tool.started'
      sessionId: string
      runId: string
      toolCallId: string
      toolName: string
      arguments: string
      actorRole?: 'router' | 'worker'
    }
  | {
      type: 'tool.finished'
      sessionId: string
      runId: string
      toolCallId: string
      toolName: string
      isError: boolean
      details?: unknown
      actorRole?: 'router' | 'worker'
    }
  | {
      type: 'run.status'
      sessionId: string
      runId: string
      status: 'running' | 'idle' | 'failed' | 'cancelled'
      error?: string
      actorRole?: 'router' | 'worker'
    }
  | {
      type: 'context.updated'
      sessionId: string
      runId: string
      tokens: number
      budget: number
      compacted: boolean
    }
  | {
      type: 'session.updated'
      session: SessionSummary
    }

export type SessionRuntimeState =
  | 'starting'
  | 'ready'
  | 'running'
  | 'idle'
  | 'closing'
  | 'closed'
  | 'crashed'

/** Read-only runtime identity returned to the Host and diagnostics surfaces. */
export interface SessionRuntimeSnapshot {
  runtimeId: string
  sessionId: string
  state: SessionRuntimeState
  startedAt: string
  lastUsedAt: string
  restartCount: number
  lastError?: string
}

/** Host-internal runtime lifecycle events. UI never depends on process details. */
export type SessionRuntimeLiveEvent =
  | { type: 'runtime.updated'; runtime: SessionRuntimeSnapshot }
  | {
      type: 'runtime.exited'
      runtimeId: string
      sessionId: string
      code: number | null
      expected: boolean
    }

export interface SessionPromptInput {
  sessionId: string
  text: string
  attachments?: AttachmentDescriptor[] | undefined
  workingDirectory?: string | undefined
}

export interface AttachmentDescriptor {
  name: string
  /** The real user path. Agent tools must use this path. */
  path: string
  /** Optional managed copy used only for thumbnails and previews. */
  previewPath?: string | undefined
  size: number
  kind?: 'file' | 'directory' | undefined
}

export type AttachmentPreview =
  | { kind: 'image'; dataUrl: string }
  | { kind: 'text'; text: string; variant: 'plain' | 'pdf' | 'document' | 'presentation' | 'spreadsheet' }

export interface BrowserBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface BrowserTabState {
  id: string
  title: string
  url: string
  loading: boolean
  active: boolean
}

export interface BrowserHistoryEntry {
  url: string
  title: string
  visitedAt: string
}

export interface BrowserDownloadState {
  id: string
  filename: string
  path: string
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted'
  receivedBytes: number
  totalBytes: number
}

export interface BrowserState {
  open: boolean
  visible: boolean
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  activeTabId?: string | undefined
  tabs: BrowserTabState[]
  downloads: BrowserDownloadState[]
  history: BrowserHistoryEntry[]
  error?: string | undefined
}

export interface BrowserLiveEvent {
  type: 'state'
  state: BrowserState
}

export interface BrowserBridge {
  getState(): Promise<BrowserState>
  open(url?: string): Promise<BrowserState>
  close(): Promise<BrowserState>
  navigate(url: string): Promise<BrowserState>
  newTab(url?: string): Promise<BrowserState>
  activateTab(tabId: string): Promise<BrowserState>
  closeTab(tabId: string): Promise<BrowserState>
  revealDownload(downloadId: string): Promise<boolean>
  back(): Promise<BrowserState>
  forward(): Promise<BrowserState>
  reload(): Promise<BrowserState>
  setBounds(bounds: BrowserBounds): Promise<void>
  capture(): Promise<string | undefined>
  onEvent(listener: (event: BrowserLiveEvent) => void): () => void
}

export interface SessionBridge {
  list(): Promise<SessionSummary[]>
  create(sessionId?: string, parentSessionId?: string): Promise<SessionSummary>
  getEvents(sessionId: string): Promise<SessionTimelineEvent[]>
  prompt(input: SessionPromptInput): Promise<SessionSummary>
  cancel(sessionId: string): Promise<void>
  attach(sessionId: string): Promise<AttachmentDescriptor[]>
  attachPaths(sessionId: string, paths: string[]): Promise<AttachmentDescriptor[]>
  pathForFile(file: File): string
  chooseDirectory(): Promise<string | undefined>
  setWorkingDirectory(sessionId: string, workingDirectory: string): Promise<SessionSummary>
  clearWorkingDirectory(sessionId: string): Promise<SessionSummary>
  markRead(sessionId: string): Promise<SessionSummary>
  setPinned(sessionId: string, pinned: boolean): Promise<SessionSummary>
  setArchived(sessionId: string, archived: boolean): Promise<SessionSummary>
  getAttachmentPreview(path: string): Promise<AttachmentPreview | undefined>
  onEvent(listener: (event: SessionLiveEvent) => void): () => void
}

export interface AgentComputerProviderCapability {
  id: 'built-in-browser' | 'secure-vm' | 'host-computer'
  label: string
  kind: 'browser' | 'desktop'
  isolation: 'browser-session' | 'virtual-machine' | 'host-permissions'
  available: boolean
  reason?: string | undefined
}

export interface RuntimeCapabilities {
  platform: NodeJS.Platform
  shell: {
    available: boolean
    backend: string
    reason?: string
  }
  agentComputer: {
    defaultProvider: 'built-in-browser' | 'secure-vm' | 'host-computer'
    providers: AgentComputerProviderCapability[]
  }
}

export interface ThemeState {
  shouldUseDarkColors: boolean
}

export interface LifecycleBridge {
  onShowTasks(listener: () => void): () => void
}

export interface ThemeBridge {
  getState(): Promise<ThemeState>
  onChange(listener: (state: ThemeState) => void): () => void
}

export type NativeLocale = 'en' | 'zh-CN'

export interface I18nBridge {
  getNativeLocale(): Promise<NativeLocale>
}

export interface ArtifactBridge {
  open(path: string): Promise<void>
  reveal(path: string): Promise<void>
}

export interface VisibleFileChange {
  path: string
  displayPath: string
  additions: number
  deletions: number
  lines: WorkspaceDiffLine[]
  changeIds: string[]
}

export interface WorkspaceUndoResult {
  restored: string[]
  removed: string[]
  failed: string[]
}

export interface WorkspaceBridge {
  undoChanges(changeIds: string[]): Promise<WorkspaceUndoResult>
}

export interface BarnBridge {
  platform: NodeJS.Platform
  getCapabilities(): Promise<RuntimeCapabilities>
  theme: ThemeBridge
  i18n: I18nBridge
  models: ModelBridge
  browser: BrowserBridge
  terminal: TerminalBridge
  artifacts: ArtifactBridge
  workspace: WorkspaceBridge
  sessions: SessionBridge
  threads: ThreadBridge
  router: RouterBridge
  delegation: DelegationBridge
  tasks: TaskBridge
  skills: SkillBridge
  permissions: PermissionBridge
  approvals: ApprovalBridge
  localSources: LocalSourceBridge
  connectorSources: ConnectorSourceBridge
  routines: RoutineNotificationBridge
  lifecycle: LifecycleBridge
  diagnostics: DiagnosticsBridge
  memory: MemoryBridge
  connectors: ConnectorBridge
  dingtalk: DingTalkBridge
}
