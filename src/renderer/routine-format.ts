import { formatLocalDateTime } from '../shared/timestamp'

const ISO_TIMESTAMP = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/gu

/** Replace raw UTC evidence timestamps in cards recorded before local formatting shipped. */
export function formatRoutineQuote(quote: string): string {
  return quote.replace(ISO_TIMESTAMP, (value) => formatLocalDateTime(value))
}

/** Merge a durable snapshot with live events that may arrive while it is loading. */
export function mergeRoutineNotifications<T extends { id: string }>(snapshot: T[], current: T[]): T[] {
  const snapshotIds = new Set(snapshot.map((notification) => notification.id))
  return [...snapshot, ...current.filter((notification) => !snapshotIds.has(notification.id))]
}
