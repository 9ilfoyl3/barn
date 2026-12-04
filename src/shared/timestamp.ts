/** Format a timestamp as `yyyy-MM-dd HH:mm:ss` in the host's local timezone. */
export function formatLocalDateTime(value: string | number | Date): string {
  const date = value instanceof Date ? value : new Date(value)
  if (!Number.isFinite(date.getTime())) return String(value)
  try {
    return new Intl.DateTimeFormat('sv-SE', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      hourCycle: 'h23',
    }).format(date)
  } catch {
    return date.toISOString()
  }
}
