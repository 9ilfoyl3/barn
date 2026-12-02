import { DENIED_PATH_FRAGMENTS } from '../access/denied-paths'

const DENIED_FILE_NAMES = new Set([
  '.env',
  '.git-credentials',
  '.netrc',
  '.npmrc',
  '.pypirc',
  'auth.json',
  'credentials',
  'credentials.json',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'id_rsa',
])

const DENIED_DIRECTORY_SEGMENTS = new Set([
  '.ssh',
  '.aws',
  '.docker',
  '.gnupg',
  '.password-store',
])

export function isDeniedPath(path: string): boolean {
  const normalized = path.replaceAll('\\', '/').toLowerCase()
  const segments = normalized.split('/').filter(Boolean)
  const name = segments.at(-1) ?? ''
  if (DENIED_FILE_NAMES.has(name) || name.startsWith('.env.')) return true
  if (segments.some((segment) => DENIED_DIRECTORY_SEGMENTS.has(segment))) return true
  if (segments.some((segment) => segment.includes('keychain'))) return true
  if (DENIED_PATH_FRAGMENTS.some((fragment) => normalized.includes(fragment))) return true
  return normalized.includes('/.config/gcloud/') || normalized.endsWith('/.config/gcloud')
}

export function isGeneratedDirectory(name: string): boolean {
  return name === '.git' || name === 'node_modules'
}
