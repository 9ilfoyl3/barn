export const USER_NAME_STORAGE_KEY = 'barn.user-name'
export const MAX_USER_NAME_LENGTH = 40

export function normalizeUserName(value: string): string {
  return value.trim().replace(/\s+/g, ' ').slice(0, MAX_USER_NAME_LENGTH)
}

export function readStoredUserName(): string | undefined {
  try {
    const value = window.localStorage.getItem(USER_NAME_STORAGE_KEY)
    if (value === null) return undefined
    const name = normalizeUserName(value)
    return name.length > 0 ? name : undefined
  } catch {
    return undefined
  }
}

export function persistUserName(name: string): string {
  const normalized = normalizeUserName(name)
  try {
    window.localStorage.setItem(USER_NAME_STORAGE_KEY, normalized)
  } catch {
    // The in-memory name still takes effect for the current app session.
  }
  return normalized
}
