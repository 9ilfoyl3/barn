import type { ConnectorIdentity, ConnectorMention, ConnectorSourceConfig } from '../../shared/models'
import type { CollectedConnectorEvent, ConnectorEventSource, ConnectorEventSourceContext } from './event-source'
import {
  hash,
  identityAliases,
  isRecord,
  mentionsInText,
  recordsFrom,
  text,
  dingtalkCursorText,
  dingtalkTimeText,
  displayTime,
  truncate,
  watchTaskPrompt,
  latestOccurredAt,
} from './event-source-utils'

interface DingtalkMessage {
  id: string
  text: string
  sender?: string
  senderId?: string
  mentions: ConnectorMention[]
  mentionsMe: boolean
  occurredAt: string
}

interface DingtalkTodo {
  id: string
  title: string
  dueAt?: string
  status: string
  occurredAt: string
}

type DingtalkSourceConfig = Extract<ConnectorSourceConfig, { kind: 'dingtalk' }>

export class DingtalkEventSource implements ConnectorEventSource {
  readonly kind = 'dingtalk' as const

  async collect({ source, connector, cursor, read, identity }: ConnectorEventSourceContext): Promise<CollectedConnectorEvent[]> {
    const config = source.config
    if (config.kind !== 'dingtalk') throw new Error('DingTalk event source received a non-DingTalk source')
    const events: CollectedConnectorEvent[] = []
    const target = config.conversationId === undefined ? { userId: config.userId! } : { conversationId: config.conversationId }
    const identityValue = config.trigger?.mentionMe === true ? await identity() : undefined
    if (config.events.includes('messages')) {
      const args = {
        ...target,
        direction: cursor === undefined ? 'older' : 'newer',
        limit: 50,
        ...(cursor === undefined ? {} : { time: dingtalkCursorText(cursor) }),
      }
      const value = await read('dingtalk.messageList', args)
      for (const item of recordsFrom(value, ['messages', 'items'])) {
        const message = dingtalkMessage(item, identityValue)
        if (message === undefined) continue
        events.push(dingtalkMessageEvent(connector, config, message, target))
      }
    }
    if (config.events.includes('todos')) {
      const value = await read('dingtalk.todoList', { page: 1, size: 50 })
      for (const item of recordsFrom(value, ['tasks', 'items'])) {
        const todo = dingtalkTodo(item)
        if (todo === undefined) continue
        events.push(dingtalkTodoEvent(connector, config, todo))
      }
    }
    return events
  }

  cursorFor(events: readonly CollectedConnectorEvent[], previous: string | undefined): string | undefined {
    return latestOccurredAt(events.filter((event) => event.kind === 'dingtalk_message')) ?? previous
  }
}

function dingtalkMessageEvent(
  connector: { name: string },
  config: DingtalkSourceConfig,
  message: DingtalkMessage,
  target: Record<string, string>,
): CollectedConnectorEvent {
  const targetKey = config.conversationId ?? config.userId ?? 'unknown'
  const summary = [
    `DingTalk · ${connector.name}`,
    message.sender === undefined ? undefined : `From: ${message.sender}`,
    `At: ${displayTime(message.occurredAt)}`,
    message.mentionsMe ? 'Mentions: you' : undefined,
    '',
    message.text,
  ].filter((line): line is string => line !== undefined).join('\n')
  return {
    provider: 'dingtalk',
    text: message.text,
    ...(message.sender === undefined ? {} : { actor: message.sender }),
    mentions: message.mentions,
    mentionsMe: message.mentionsMe,
    eventKey: `dingtalk-message:${targetKey}:${message.id}`,
    matterKey: `dingtalk:${targetKey}:message:${message.id}`,
    kind: 'dingtalk_message',
    title: `DingTalk message${message.sender === undefined ? '' : ` from ${message.sender}`}: ${truncate(message.text, 120)}`,
    summary,
    occurredAt: message.occurredAt,
    taskTitle: `Review DingTalk message: ${truncate(message.text, 120)}`,
    taskPrompt: watchTaskPrompt(connector.name, `${summary}\n\nTarget: ${JSON.stringify(target)}`, config),
  }
}

function dingtalkTodoEvent(
  connector: { name: string },
  config: DingtalkSourceConfig,
  todo: DingtalkTodo,
): CollectedConnectorEvent {
  const summary = [
    `DingTalk todo · ${connector.name}`,
    `Status: ${todo.status}`,
    todo.dueAt === undefined ? undefined : `Due: ${displayTime(todo.dueAt)}`,
    `Updated: ${displayTime(todo.occurredAt)}`,
  ].filter((line): line is string => line !== undefined).join('\n')
  return {
    provider: 'dingtalk',
    text: todo.title,
    mentions: [],
    mentionsMe: false,
    eventKey: `dingtalk-todo:${todo.id}:${todo.status}:${todo.dueAt ?? ''}`,
    matterKey: `dingtalk:todo:${todo.id}`,
    kind: 'dingtalk_todo',
    title: `DingTalk todo: ${truncate(todo.title, 140)}`,
    summary,
    occurredAt: todo.occurredAt,
    taskTitle: `Review DingTalk todo: ${truncate(todo.title, 120)}`,
    taskPrompt: watchTaskPrompt(connector.name, `${summary}\n${todo.title}`, config),
  }
}

function dingtalkMessage(value: Record<string, unknown>, identity: ConnectorIdentity | undefined): DingtalkMessage | undefined {
  const body = text(value.text ?? value.content ?? value.body ?? value.message)
  if (body === undefined) return undefined
  const id = text(value.messageId ?? value.msgId ?? value.id ?? value.uuid) ?? hash(JSON.stringify(value))
  const sender = text(value.senderName ?? value.sender ?? value.senderId ?? value.from)
  const senderId = text(value.senderId ?? value.senderOpenDingTalkId ?? value.userId)
  const mentionInfo = dingtalkMentions(value, body, identity)
  return {
    id,
    text: body,
    ...(sender === undefined ? {} : { sender }),
    ...(senderId === undefined ? {} : { senderId }),
    mentions: mentionInfo.mentions,
    mentionsMe: mentionInfo.mentionsMe,
    occurredAt: dingtalkTimeText(value.createTime ?? value.createdAt ?? value.time ?? value.sendTime) ?? new Date().toISOString(),
  }
}

function dingtalkMentions(
  value: Record<string, unknown>,
  body: string,
  identity: ConnectorIdentity | undefined,
): { mentions: ConnectorMention[]; mentionsMe: boolean } {
  const aliases = identityAliases(identity)
  const names = new Set<string>()
  for (const field of ['atUsers', 'mentionedUsers', 'mentions', 'atUserIds', 'mentionedUserIds']) {
    const raw = value[field]
    if (!Array.isArray(raw)) continue
    for (const entry of raw) {
      if (typeof entry === 'string') {
        if (entry.trim().length > 0) names.add(entry.trim())
      } else if (isRecord(entry)) {
        const name = text(entry.name ?? entry.displayName ?? entry.userName ?? entry.id ?? entry.userId)
        if (name !== undefined) names.add(name)
      }
    }
  }
  const textMention = mentionsInText(body, identity)
  for (const mention of textMention.mentions) names.add(mention.name)
  const mentions = [...names].map((name) => ({
    name,
    isSelf: aliases.some((alias) => name.toLocaleLowerCase() === alias),
  }))
  const explicit = value.mentionsMe === true
    || value.atMe === true
    || value.isAtMe === true
    || value.mentionedMe === true
  return {
    mentions,
    mentionsMe: explicit || textMention.mentionsMe || mentions.some((mention) => mention.isSelf),
  }
}

function dingtalkTodo(value: Record<string, unknown>): DingtalkTodo | undefined {
  const title = text(value.title ?? value.subject ?? value.name ?? value.content)
  if (title === undefined) return undefined
  const status = text(value.status ?? value.state) ?? (value.completed === true || value.done === true ? 'completed' : 'open')
  if (/completed|done|closed|cancelled/iu.test(status)) return undefined
  const id = text(value.id ?? value.taskId ?? value.todoId) ?? hash(JSON.stringify(value))
  const dueAt = dingtalkTimeText(value.dueTime ?? value.dueAt ?? value.deadline)
  return {
    id,
    title,
    status,
    ...(dueAt === undefined ? {} : { dueAt }),
    occurredAt: dingtalkTimeText(value.updatedAt ?? value.modifiedAt ?? value.createdAt ?? value.dueTime) ?? new Date().toISOString(),
  }
}
