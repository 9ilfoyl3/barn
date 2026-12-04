import type {
  AttachmentDescriptor,
  SessionLiveEvent,
  SessionTimelineEvent,
  VisibleMessage,
  RoutineRecurrence,
  VisibleResultCard,
  VisibleResultCardKind,
  VisibleTaskRef,
  VisibleFileChange,
} from '../shared/models'
import { attachmentDisplayName } from '../shared/attachments'

export interface ToolCallView {
  id: string
  name: string
  arguments: string
  status: 'running' | 'success' | 'error'
  output?: string
  details?: unknown
}

export type ConversationPart =
  | { type: 'thinking'; text: string; streaming?: boolean }
  | { type: 'text'; text: string; streaming?: boolean }
  | { type: 'tool'; tool: ToolCallView }

export interface ChatMessage {
  key: string
  role: 'user' | 'assistant'
  actorRole?: 'router' | 'worker'
  parts: ConversationPart[]
  attachments: AttachmentDescriptor[]
  isError: boolean
  resultCard?: VisibleResultCard
  routerRequestId?: string
  taskId?: string
  taskRefs?: VisibleTaskRef[]
  routineDelivery?: boolean
  routineTitle?: string
  routinePrompt?: string
  routineRecurrence?: RoutineRecurrence
  taskResult?: boolean
  fileChanges?: VisibleFileChange[]
  createdAt?: string
}

export interface AssistantReplyView {
  message: ChatMessage
  sourceUser?: ChatMessage
  quotedUser?: ChatMessage
}

export type ConversationMessageGroup =
  | { kind: 'user'; key: string; message: ChatMessage }
  | { kind: 'assistant'; key: string; replies: AssistantReplyView[] }
  | { kind: 'proactive'; key: string; message: ChatMessage }

/** Group assistant turns so adjacent replies can share one continuous guide line. */
export function groupConversationMessages(messages: ChatMessage[]): ConversationMessageGroup[] {
  const groups: ConversationMessageGroup[] = []
  const users: ChatMessage[] = []
  let assistantGroup: Extract<ConversationMessageGroup, { kind: 'assistant' }> | undefined

  for (const message of messages) {
    if (message.role === 'user') {
      assistantGroup = undefined
      users.push(message)
      groups.push({ kind: 'user', key: `user:${message.key}`, message })
      continue
    }

    if (message.routineDelivery === true) {
      assistantGroup = undefined
      groups.push({ kind: 'proactive', key: `proactive:${message.key}`, message })
      continue
    }

    if (assistantGroup === undefined) {
      assistantGroup = { kind: 'assistant', key: `assistant:${message.key}`, replies: [] }
      groups.push(assistantGroup)
    }

    const sourceUser = sourceUserFor(message, users)
    const isContinuation = assistantGroup.replies.length > 0
    const quoteNeeded = isContinuation && sourceUser !== undefined
    assistantGroup.replies.push({
      message,
      ...(sourceUser === undefined ? {} : { sourceUser }),
      ...(quoteNeeded ? { quotedUser: sourceUser } : {}),
    })
  }

  return groups
}

function sourceUserFor(assistant: ChatMessage, users: ChatMessage[]): ChatMessage | undefined {
  if (assistant.routerRequestId !== undefined) {
    const requestUser = users.findLast((user) => user.routerRequestId === assistant.routerRequestId)
    if (requestUser !== undefined) return requestUser
  }
  return users.at(-1)
}

export type ConversationRenderEntry =
  | { kind: 'group'; group: ConversationMessageGroup }
  | { kind: 'task-result'; message: ChatMessage }

/** Keep Task results on their real timeline position while grouping normal replies. */
export function conversationRenderEntries(messages: ChatMessage[]): ConversationRenderEntry[] {
  const entries: ConversationRenderEntry[] = []
  let run: ChatMessage[] = []
  const flushRun = (): void => {
    if (run.length === 0) return
    for (const group of groupConversationMessages(run)) entries.push({ kind: 'group', group })
    run = []
  }
  for (const message of messages) {
    if (message.taskResult === true) {
      flushRun()
      entries.push({ kind: 'task-result', message })
      continue
    }
    run.push(message)
  }
  flushRun()
  return entries
}

export type ConversationDisplayPart =
  | Exclude<ConversationPart, { type: 'tool' }>
  | { type: 'tool-group'; key: string; tools: ToolCallView[] }

export function groupConversationParts(parts: ConversationPart[]): ConversationDisplayPart[] {
  const grouped: ConversationDisplayPart[] = []
  let tools: ToolCallView[] = []

  const flushTools = (): void => {
    if (tools.length === 0) return
    grouped.push({ type: 'tool-group', key: tools[0]?.id ?? 'tools', tools })
    tools = []
  }

  for (const part of parts) {
    if (part.type === 'tool') {
      tools.push(part.tool)
      continue
    }
    flushTools()
    grouped.push(part)
  }
  flushTools()
  return grouped
}

export function applyLiveEvent(
  current: ConversationPart[],
  event: SessionLiveEvent,
): ConversationPart[] {
  if (event.type === 'assistant.thinking') {
    return appendStreamingText(current, 'thinking', event.delta)
  }
  if (event.type === 'assistant.delta') {
    return appendStreamingText(current, 'text', event.delta)
  }
  if (event.type === 'tool.started') {
    const existing = current.findIndex((part) => part.type === 'tool' && part.tool.id === event.toolCallId)
    if (existing >= 0) {
      return current.map((part, index) => index === existing && part.type === 'tool'
        ? { type: 'tool', tool: { ...part.tool, name: event.toolName, arguments: event.arguments } }
        : part)
    }
    return [
      ...completeActiveStream(current),
      {
        type: 'tool',
        tool: {
          id: event.toolCallId,
          name: event.toolName,
          arguments: event.arguments,
          status: 'running',
        },
      },
    ]
  }
  if (event.type === 'tool.finished') {
    return current.map((part) => part.type === 'tool' && part.tool.id === event.toolCallId
      ? {
          type: 'tool',
          tool: {
            ...part.tool,
            status: event.isError ? 'error' : 'success',
            ...(event.details === undefined ? {} : { details: event.details }),
          },
        }
      : part)
  }
  return current
}

export function messagesFromEvents(events: SessionTimelineEvent[]): ChatMessage[] {
  const messages: ChatMessage[] = []
  for (const event of events) {
    if (event.type !== 'agent.message' || !isRecord(event.data) || !isRecord(event.data.message)) continue
    const message = event.data.message
    const actorRole = visibleActorRole(event.data.actorRole)
    if (message.role === 'user') {
      const rawText = typeof event.data.visibleText === 'string' && event.data.visibleText.trim().length > 0
        ? event.data.visibleText
        : contentText(message.content)
      const legacy = splitLegacyAttachments(rawText)
      const explicitAttachments = attachmentList(event.data.attachments)
      messages.push({
        key: event.eventId,
        role: actorRole === 'router' ? 'assistant' : 'user',
        ...(actorRole === undefined ? {} : { actorRole }),
        parts: legacy.text.length === 0 ? [] : [{ type: 'text', text: legacy.text }],
        attachments: explicitAttachments.length > 0 ? explicitAttachments : legacy.attachments,
        isError: false,
      })
      continue
    }
    if (message.role === 'toolResult') {
      const target = messages.findLast((entry) => entry.role === 'assistant')
      if (target === undefined) continue
      const toolCallId = typeof message.toolCallId === 'string' ? message.toolCallId : ''
      const part = target.parts.find((entry) => entry.type === 'tool' && entry.tool.id === toolCallId)
      if (part?.type === 'tool') {
        part.tool.status = message.isError === true ? 'error' : 'success'
        part.tool.output = contentText(message.content)
        if (message.details !== undefined) part.tool.details = message.details
      }
      continue
    }
    if (message.role !== 'assistant') continue
    if (isCancelledAssistantMessage(message)) continue

    let target = messages.at(-1)
    if (target?.role !== 'assistant' || target.actorRole !== actorRole) {
      target = {
        key: event.eventId,
        role: 'assistant',
        ...(actorRole === undefined ? {} : { actorRole }),
        parts: [],
        attachments: [],
        isError: false,
      }
      messages.push(target)
    }

    if (typeof message.content === 'string') {
      appendPersistedText(target.parts, 'text', message.content)
    } else if (Array.isArray(message.content)) {
      for (const item of message.content) {
        if (!isRecord(item)) continue
        if (item.type === 'text' && typeof item.text === 'string') {
          appendPersistedText(target.parts, 'text', item.text)
        } else if (item.type === 'thinking' && typeof item.thinking === 'string') {
          appendPersistedText(target.parts, 'thinking', item.thinking)
        } else if (item.type === 'toolCall' && typeof item.name === 'string') {
          target.parts.push({
            type: 'tool',
            tool: {
              id: typeof item.id === 'string' ? item.id : `${event.eventId}:${toolPartCount(target.parts)}`,
              name: item.name,
              arguments: isRecord(item.arguments) ? JSON.stringify(item.arguments) : '',
              status: 'running',
            },
          })
        }
      }
    }
    if (message.stopReason === 'error' || message.isError === true) target.isError = true
  }
  return messages
}

function appendStreamingText(
  current: ConversationPart[],
  type: 'thinking' | 'text',
  delta: string,
): ConversationPart[] {
  const completed = completeActiveStream(current)
  const last = completed.at(-1)
  if (last?.type === type) {
    completed[completed.length - 1] = {
      type,
      text: last.text + delta,
      streaming: true,
    }
  } else {
    completed.push({ type, text: delta, streaming: true })
  }
  return completed
}

function completeActiveStream(current: ConversationPart[]): ConversationPart[] {
  const last = current.at(-1)
  if (last === undefined || (last.type !== 'thinking' && last.type !== 'text') || last.streaming !== true) {
    return [...current]
  }
  return [
    ...current.slice(0, -1),
    { ...last, streaming: false },
  ]
}

function appendPersistedText(
  parts: ConversationPart[],
  type: 'thinking' | 'text',
  text: string,
): void {
  if (text.length === 0) return
  const last = parts.at(-1)
  if (last?.type === type) {
    last.text = last.text.length === 0 ? text : `${last.text}\n${text}`
    return
  }
  parts.push({ type, text })
}

function toolPartCount(parts: ConversationPart[]): number {
  return parts.filter((part) => part.type === 'tool').length
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.flatMap((item) => {
    if (!isRecord(item)) return []
    if (item.type === 'text' && typeof item.text === 'string') return [item.text]
    if (item.type === 'image') return ['[image]']
    return []
  }).join('\n')
}

function isCancelledAssistantMessage(message: Record<string, unknown>): boolean {
  if (message.stopReason === 'error' && contentText(message.content).trim() === 'Request aborted') return true
  if (message.stopReason !== 'aborted') return false
  if (typeof message.content === 'string') return message.content.trim().length === 0
  return Array.isArray(message.content) && message.content.length === 0
}

function attachmentList(value: unknown): AttachmentDescriptor[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry): AttachmentDescriptor[] => isRecord(entry)
    && typeof entry.name === 'string'
    && typeof entry.path === 'string'
    && typeof entry.size === 'number'
    ? [{
        name: attachmentDisplayName({ name: entry.name, path: entry.path }),
        path: entry.path,
        size: entry.size,
        ...(entry.kind === 'file' || entry.kind === 'directory' ? { kind: entry.kind } : {}),
      }]
    : [])
}

function splitLegacyAttachments(value: string): {
  text: string
  attachments: AttachmentDescriptor[]
} {
  const marker = '\n\nAttached files:\n'
  const index = value.lastIndexOf(marker)
  if (index < 0) return { text: value, attachments: [] }
  const text = value.slice(0, index).trimEnd()
  const attachments = value.slice(index + marker.length).split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2).trim())
    .filter(Boolean)
    .map((path) => ({
      name: attachmentDisplayName({ name: path, path }),
      path,
      size: 0,
    }))
  return attachments.length === 0 ? { text: value, attachments: [] } : { text, attachments }
}

function visibleFileChanges(value: unknown): VisibleFileChange[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry): VisibleFileChange[] => {
    if (!isRecord(entry)) return []
    if (typeof entry.path !== 'string' || typeof entry.displayPath !== 'string') return []
    return [{
      path: entry.path,
      displayPath: entry.displayPath,
      additions: nonNegativeNumber(entry.additions),
      deletions: nonNegativeNumber(entry.deletions),
      lines: visibleDiffLines(entry.lines),
      changeIds: Array.isArray(entry.changeIds)
        ? entry.changeIds.filter((id): id is string => typeof id === 'string')
        : [],
    }]
  })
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

function visibleActorRole(value: unknown): ChatMessage['actorRole'] {
  return value === 'router' || value === 'worker' ? value : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function chatMessagesFromThread(messages: VisibleMessage[]): ChatMessage[] {
  return messages.flatMap((message): ChatMessage[] => {
    if (message.role !== 'user' && message.role !== 'assistant') return []
    const text = visibleMessageText(message.content)
    if (text.trim().length === 0) return []
    const resultCard = parseVisibleResultCard(message.metadata.resultCard)
    const routerRequestId = typeof message.metadata.routerRequestId === 'string'
      ? message.metadata.routerRequestId
      : undefined
    const taskId = typeof message.metadata.taskId === 'string' ? message.metadata.taskId : undefined
    const taskRefs = parseVisibleTaskRefs(message.metadata.taskRefs)
    const actorRole = visibleActorRole(message.metadata.actorRole)
    const taskResult = message.metadata.taskResult === true
    const fileChanges = visibleFileChanges(message.metadata.fileChanges)
    const routerError = message.metadata.routerError === true
    const routineDelivery = message.metadata.routineDelivery === true
    const routineTitle = typeof message.metadata.routineTitle === 'string' ? message.metadata.routineTitle : undefined
    const routinePrompt = typeof message.metadata.routinePrompt === 'string' ? message.metadata.routinePrompt : undefined
    const routineRecurrence = message.metadata.routineRecurrence === 'daily' || message.metadata.routineRecurrence === 'weekdays' || message.metadata.routineRecurrence === 'weekly'
      ? message.metadata.routineRecurrence
      : message.metadata.routineRecurrence === 'none' ? 'none' : undefined
    return [{
      key: `thread:${message.id}`,
      role: message.role,
      ...(actorRole === undefined ? {} : { actorRole }),
      parts: [{ type: 'text', text }],
      attachments: attachmentNames(message.metadata).map((name) => ({ name, path: name, size: 0 })),
      isError: routerError,
      ...(resultCard === undefined ? {} : { resultCard }),
      ...(routerRequestId === undefined ? {} : { routerRequestId }),
      ...(taskId === undefined ? {} : { taskId }),
      ...(taskRefs.length === 0 ? {} : { taskRefs }),
      ...(taskResult ? { taskResult: true } : {}),
      ...(fileChanges.length === 0 ? {} : { fileChanges }),
      ...(routineDelivery ? { routineDelivery: true } : {}),
      ...(routineTitle === undefined ? {} : { routineTitle }),
      ...(routinePrompt === undefined ? {} : { routinePrompt }),
      ...(routineRecurrence === undefined ? {} : { routineRecurrence }),
      createdAt: message.createdAt,
    }]
  })
}

function visibleMessageText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.flatMap((part): string[] => {
    if (typeof part !== 'object' || part === null || Array.isArray(part)) return []
    const record = part as Record<string, unknown>
    return record.type === 'text' && typeof record.text === 'string' ? [record.text] : []
  }).join('\n')
}

function attachmentNames(metadata: Record<string, unknown>): string[] {
  const names = metadata.attachmentNames
  return Array.isArray(names) ? names.filter((name): name is string => typeof name === 'string') : []
}

function parseVisibleTaskRefs(value: unknown): VisibleTaskRef[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry): VisibleTaskRef[] => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return []
    const record = entry as Record<string, unknown>
    if (typeof record.taskId !== 'string' || record.taskId.length === 0) return []
    if (record.role !== 'created' && record.role !== 'mentioned' && record.role !== 'result') return []
    return [{
      taskId: record.taskId,
      role: record.role,
      ...(typeof record.title === 'string' && record.title.length > 0 ? { title: record.title } : {}),
    }]
  }).slice(0, 20)
}

export function mergeThreadAndSessionMessages(
  threadMessages: VisibleMessage[],
  sessionMessages: ChatMessage[],
): ChatMessage[] {
  return chatMessagesFromThread(threadMessages).map((threadMessage) => {
    // The Principal Thread owns visible user text. Session events may contain
    // Router-injected context and must never replace the user's actual message.
    if (threadMessage.role === 'user') return threadMessage
    const text = chatMessageText(threadMessage)
    const match = sessionMessages.find((sessionMessage) => (
      sessionMessage.role === threadMessage.role && chatMessageText(sessionMessage).includes(text)
    ))
    return match === undefined
      ? threadMessage
      : {
          ...match,
          key: threadMessage.key,
          ...(threadMessage.resultCard === undefined ? {} : { resultCard: threadMessage.resultCard }),
          ...(threadMessage.actorRole === undefined ? {} : { actorRole: threadMessage.actorRole }),
          ...(threadMessage.routerRequestId === undefined ? {} : { routerRequestId: threadMessage.routerRequestId }),
          ...(threadMessage.taskId === undefined ? {} : { taskId: threadMessage.taskId }),
          ...(threadMessage.taskRefs === undefined ? {} : { taskRefs: threadMessage.taskRefs }),
          ...(threadMessage.taskResult === true ? { taskResult: true } : {}),
          ...(threadMessage.routineDelivery === true ? { routineDelivery: true } : {}),
          ...(threadMessage.routineTitle === undefined ? {} : { routineTitle: threadMessage.routineTitle }),
          ...(threadMessage.routinePrompt === undefined ? {} : { routinePrompt: threadMessage.routinePrompt }),
          ...(threadMessage.routineRecurrence === undefined ? {} : { routineRecurrence: threadMessage.routineRecurrence }),
          ...(threadMessage.createdAt === undefined ? {} : { createdAt: threadMessage.createdAt }),
        }
  })
}

export function filterLivePartsAgainstThread(
  liveParts: ConversationPart[],
  threadMessages: VisibleMessage[],
): ConversationPart[] {
  const committed = new Set(threadMessages
    .filter((message) => message.role === 'assistant')
    .map((message) => visibleMessageText(message.content).trim())
    .filter(Boolean))
  return liveParts.filter((part) => part.type !== 'text' || !committed.has(part.text.trim()))
}

function chatMessageText(message: ChatMessage): string {
  return message.parts.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n')
}


const RESULT_CARD_KINDS: readonly VisibleResultCardKind[] = ['file', 'link', 'task', 'map']
const MAX_RESULT_IMAGE_DATA_URL_LENGTH = 2_000_000
const RESULT_IMAGE_PATTERN = /^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=\s]+$/i

/** Parse untrusted Thread metadata into the small result-card surface the UI supports. */
export function parseVisibleResultCard(value: unknown): VisibleResultCard | undefined {
  if (!isRecord(value) || value.version !== 1) return undefined
  if (typeof value.kind !== 'string' || !RESULT_CARD_KINDS.includes(value.kind as VisibleResultCardKind)) return undefined
  const title = boundedText(value.title, 160)
  if (title === undefined) return undefined
  const description = boundedText(value.description, 500)
  const provider = boundedText(value.provider, 60)
  const meta = boundedText(value.meta, 120)
  const status = boundedText(value.status, 60)
  const href = safeHttpsUrl(value.href)
  const filePath = absolutePath(value.filePath)
  const fileAction = value.fileAction === 'created' || value.fileAction === 'updated' ? value.fileAction : undefined
  const image = resultCardImage(value.image)
  return {
    version: 1,
    kind: value.kind as VisibleResultCardKind,
    title,
    ...(description === undefined ? {} : { description }),
    ...(provider === undefined ? {} : { provider }),
    ...(meta === undefined ? {} : { meta }),
    ...(status === undefined ? {} : { status }),
    ...(href === undefined ? {} : { href }),
    ...(filePath === undefined ? {} : { filePath }),
    ...(fileAction === undefined ? {} : { fileAction }),
    ...(image === undefined ? {} : { image }),
  }
}

function resultCardImage(value: unknown): VisibleResultCard['image'] {
  if (!isRecord(value)) return undefined
  const dataUrl = boundedText(value.dataUrl, MAX_RESULT_IMAGE_DATA_URL_LENGTH)
  const alt = boundedText(value.alt, 160)
  if (dataUrl === undefined || alt === undefined || !RESULT_IMAGE_PATTERN.test(dataUrl)) return undefined
  return { dataUrl, alt }
}

function absolutePath(value: unknown): string | undefined {
  const path = boundedText(value, 4_000)
  if (path === undefined) return undefined
  return /^(?:[a-zA-Z]:[\\/]|\/)/.test(path) ? path : undefined
}

function safeHttpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const url = new URL(value.trim())
    if (url.protocol !== 'https:' || url.username.length > 0 || url.password.length > 0) return undefined
    return url.toString()
  } catch {
    return undefined
  }
}

function boundedText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return text.length === 0 || text.length > maxLength ? undefined : text
}
