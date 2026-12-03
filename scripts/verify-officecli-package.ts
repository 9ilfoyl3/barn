import { access, readFile, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { OFFICECLI_VERSION } from './officecli-assets'

const execFileAsync = promisify(execFile)

async function main(): Promise<void> {
  const appPath = process.argv[2]
  if (appPath === undefined) throw new Error('Usage: tsx scripts/verify-officecli-package.ts <Barn.app>')
  const target = `${process.platform}-${process.arch}`
  const binaryName = process.platform === 'win32' ? 'officecli.exe' : 'officecli'
  const binary = join(appPath, 'Contents', 'Resources', 'officecli', target, binaryName)
  await access(binary, constants.X_OK)
  const info = await stat(binary)
  if (info.size < 20_000_000) throw new Error(`OfficeCLI binary is unexpectedly small: ${info.size}`)
  const { stdout } = await execFileAsync(binary, ['--version'])
  if (stdout.trim() !== OFFICECLI_VERSION) {
    throw new Error(`OfficeCLI version mismatch: expected ${OFFICECLI_VERSION}, received ${stdout.trim()}`)
  }
  const asarPath = join(appPath, 'Contents', 'Resources', 'app.asar')
  try {
    const asar = await readFile(asarPath)
    if (asar.includes(Buffer.from('officecli-mac-'))) {
      throw new Error('OfficeCLI binary appears to be bundled inside app.asar')
    }
  } catch (error) {
    if (error instanceof Error && !('code' in error)) throw error
  }
  console.log(`OfficeCLI package verified: ${binary}`)
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
