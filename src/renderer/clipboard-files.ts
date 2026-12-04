function uniqueFiles(files: readonly File[]): File[] {
  const seen = new Set<string>()
  return files.filter((file) => {
    const key = `${file.name}\u0000${file.type}\u0000${file.size}\u0000${file.lastModified}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * Electron may expose copied Finder files through either `files` or
 * `items`; some clipboard payloads expose both representations.
 */
export function clipboardFiles(clipboardData: DataTransfer | null): File[] {
  if (clipboardData === null) return []
  const files = Array.from(clipboardData.files)
  for (const item of Array.from(clipboardData.items)) {
    if (item.kind !== 'file') continue
    const file = item.getAsFile()
    if (file !== null) files.push(file)
  }
  return uniqueFiles(files)
}
