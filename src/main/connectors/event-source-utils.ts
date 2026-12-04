import { createHash } from 'node:crypto'
import type { ConnectorIdentity, ConnectorMention, ConnectorSourceConfig } from '../../shared/models'
import { ROUTINE_CARD_INSTRUCTION } from '../tasks/routine-card'
import { formatLocalDateTime } from '../../shared/timestamp'

export function watchTaskPrompt(
  connectorName: string,
  evidence: string,
  config: Extract<ConnectorSourceConfig, { kind: 'github' | 'dingtalk' }>,
  url?: string,
): string {
  const purpose = config.purpose ?? 'analysis'
  const instruction = config.instruction?.trim() || 'Tell me when this needs my attention.'
  return [
    `A configured watch on ${connectorName} matched this item.`,
    '',
    evidence,
    ...(url === undefined ? [] : ['', `URL: ${url}`]),
    '',
    `Watch instruction: ${instruction}`,
    purpose === 'reply'
      ? 'If action is needed, prepare the reply and use the approval-backed external-write path before sending or commenting. Never claim a reply was sent without a receipt.'
      : 'If action is needed, explain the recommendation or next step. Do not change the external system.',
    ...(config.mode === 'active' && purpose === 'analysis' ? ['', ROUTINE_CARD_INSTRUCTION] : []),
  ].join('\n')
}

export function recordsFrom(value: unknown, preferredKeys: readonly string[]): Array<Record<string, unknown>> {
  const queue: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }]
  while (queue.length > 0) {
    const next = queue.shift()!
    if (Array.isArray(next.value)) return next.value.filter(isRecord)
    if (!isRecord(next.value) || next.depth >= 6) continue
    for (const key of preferredKeys) {
      const candidate = next.value[key]
      if (Array.isArray(candidate)) return candidate.filter(isRecord)
    }
    for (const candidate of Object.values(next.value)) {
      if (Array.isArray(candidate) && candidate.length > 0 && candidate.every(isRecord)) return candidate
      if (isRecord(candidate)) queue.push({ value: candidate, depth: next.depth + 1 })
    }
  }
  return []
}

export function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
}

export function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

export function integer(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined
}

export function timeText(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value < 10_000_000_000 ? value * 1_000 : value).toISOString()
  if (typeof value !== 'string' || value.trim().length === 0) return undefined
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : value
}

export function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`
}

export function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 24)
}

export function latestOccurredAt(events: readonly { occurredAt: string }[]): string | undefined {
  return events.map((event) => event.occurredAt).toSorted().at(-1)
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function mentionsInText(textValue: string, identity: ConnectorIdentity | undefined): {
  mentions: ConnectorMention[]
  mentionsMe: boolean
} {
  const aliases = identityAliases(identity)
  const mentions = aliases
    .filter((alias) => textValue.toLocaleLowerCase().includes(`@${alias}`))
    .map((alias) => ({ name: identity?.name ?? alias, isSelf: true }))
  return { mentions, mentionsMe: mentions.length > 0 }
}

export function identityAliases(identity: ConnectorIdentity | undefined): string[] {
  if (identity === undefined) return []
  return [...new Set([identity.name, identity.id, ...(identity.aliases ?? [])]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map((value) => value.trim().replace(/^@/u, '').toLocaleLowerCase()))]
}

const DINGTALK_TIME_ZONE = 'Asia/Shanghai'
const DINGTALK_UTC_OFFSET_MS = 8 * 60 * 60 * 1_000

/** Format a canonical timestamp for human-readable source evidence in the host's local timezone. */
export function displayTime(value: string): string {
  return formatLocalDateTime(value)
}

/**
 * DingTalk's CLI and message payloads use Shanghai wall-clock time without an
 * offset. Parse those values against Asia/Shanghai instead of the host zone,
 * and keep the canonical ISO value for cursors and comparisons.
 */
export function dingtalkTimeText(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value < 10_000_000_000 ? value * 1_000 : value).toISOString()
  }
  if (typeof value !== 'string' || value.trim().length === 0) return undefined
  const trimmed = value.trim()
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/u.test(trimmed)) {
    const parsed = Date.parse(trimmed)
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : trimmed
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/u.exec(trimmed)
  if (match !== null) {
    const [, year, month, day, hour = '0', minute = '0', second = '0', millisecond = '0'] = match
    const epoch = Date.UTC(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
      Number(second),
      Number(millisecond.padEnd(3, '0')),
    ) - DINGTALK_UTC_OFFSET_MS
    return new Date(epoch).toISOString()
  }
  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : trimmed
}

/** Render a canonical cursor in the `yyyy-MM-dd HH:mm:ss` Shanghai form expected by `dws`. */
export function dingtalkCursorText(value: string): string {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return value
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: DINGTALK_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date)
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((entry) => entry.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}:${part('second')}`
}
