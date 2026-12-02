import { homedir } from 'node:os'
import { join } from 'node:path'

/** Paths that stay unavailable even when an access mode grants user files. */
export const DENIED_PATH_FRAGMENTS = [
  '/library/keychains',
  '/library/mail',
  '/library/messages',
  '/library/safari',
  '/library/cookies',
  '/library/containers/com.apple.mail',
  '/library/containers/com.apple.mobilesms',
  '/library/application support/google/chrome',
  '/library/application support/firefox',
  '/library/application support/signal',
  '/library/application support/slack',
  '/appdata/local/google/chrome/user data',
  '/appdata/local/microsoft/edge/user data',
  '/appdata/local/microsoft/credentials',
  '/appdata/roaming/microsoft/credentials',
  '/appdata/roaming/microsoft/protect',
  '/appdata/roaming/mozilla/firefox/profiles',
  '/appdata/roaming/opera software',
  '/appdata/roaming/bravesoftware',
  '/.config/google-chrome',
  '/.config/chromium',
  '/.config/bravesoftware',
  '/.mozilla',
  '/.local/share/keyrings',
] as const

const DENIED_HOME_PATHS = [
  ['Library', 'Keychains'],
  ['Library', 'Mail'],
  ['Library', 'Messages'],
  ['Library', 'Safari'],
  ['Library', 'Cookies'],
  ['Library', 'Containers', 'com.apple.mail'],
  ['Library', 'Containers', 'com.apple.MobileSMS'],
  ['Library', 'Application Support', 'Google', 'Chrome'],
  ['Library', 'Application Support', 'Firefox'],
  ['Library', 'Application Support', 'Signal'],
  ['Library', 'Application Support', 'Slack'],
  ['.ssh'],
  ['.aws'],
  ['.config', 'gcloud'],
  ['.docker'],
  ['.gnupg'],
  ['.password-store'],
  ['.config', 'google-chrome'],
  ['.config', 'chromium'],
  ['.config', 'BraveSoftware'],
  ['.mozilla'],
  ['.local', 'share', 'keyrings'],
  ['AppData', 'Local', 'Google', 'Chrome', 'User Data'],
  ['AppData', 'Local', 'Microsoft', 'Edge', 'User Data'],
  ['AppData', 'Local', 'Microsoft', 'Credentials'],
  ['AppData', 'Roaming', 'Microsoft', 'Credentials'],
  ['AppData', 'Roaming', 'Microsoft', 'Protect'],
  ['AppData', 'Roaming', 'Mozilla', 'Firefox', 'Profiles'],
  ['AppData', 'Roaming', 'Opera Software'],
  ['AppData', 'Roaming', 'BraveSoftware'],
] as const

export function credentialDenyPaths(home = homedir()): string[] {
  return [...new Set(DENIED_HOME_PATHS.map((parts) => join(home, ...parts)))]
}
