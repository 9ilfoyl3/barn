export const OFFICECLI_VERSION = '1.0.163'

export interface OfficeCliAsset {
  asset: string
  sha256: string
  binary: string
}

export const OFFICECLI_ASSETS = {
  'darwin-arm64': {
    asset: 'officecli-mac-arm64',
    sha256: '12bbe7c322a4114533bcc115e8ff6255917a35de0432c85111be534c82a9cbe1',
    binary: 'officecli',
  },
  'darwin-x64': {
    asset: 'officecli-mac-x64',
    sha256: 'd9737acd91771bcdbc33850423a7edc4a805cc8dd4053a910cd88401baba630c',
    binary: 'officecli',
  },
  'win32-x64': {
    asset: 'officecli-win-x64.exe',
    sha256: '8c351bff88728b538f2754bbfd3a09ea2cf6199c78a9e4feeca717d0135a9f56',
    binary: 'officecli.exe',
  },
} as const satisfies Record<string, OfficeCliAsset>

export type OfficeCliTarget = keyof typeof OFFICECLI_ASSETS
