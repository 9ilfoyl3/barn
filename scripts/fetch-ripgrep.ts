import { createHash } from 'node:crypto'
import { chmod, copyFile, mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { unzipSync } from 'fflate'
import { x as extractTar } from 'tar'

const VERSION = '15.2.0'
const RELEASE = `https://github.com/BurntSushi/ripgrep/releases/download/${VERSION}`

const ASSETS = {
  'darwin-arm64': {
    asset: `ripgrep-${VERSION}-aarch64-apple-darwin.tar.gz`,
    sha256: '3750b2e93f37e0c692657da574d7019a101c0084da05a790c83fd335bad973e4',
    binary: 'rg',
  },
  'darwin-x64': {
    asset: `ripgrep-${VERSION}-x86_64-apple-darwin.tar.gz`,
    sha256: 'af7825fcc69a2afc7a7aea55fc9af90e26421d8f20fe59df32e233c0b8a231c1',
    binary: 'rg',
  },
  'win32-x64': {
    asset: `ripgrep-${VERSION}-x86_64-pc-windows-msvc.zip`,
    sha256: '71b2fef860abe467217a538ff31de02f5258807c0129f771846f87bd029aafc5',
    binary: 'rg.exe',
  },
} as const

type Target = keyof typeof ASSETS

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const platform = valueAfter(args, '--platform') ?? process.platform
  const arch = valueAfter(args, '--arch') ?? process.arch
  const target = `${platform}-${arch}` as Target
  const spec = ASSETS[target]
  if (spec === undefined) throw new Error(`No pinned ripgrep asset for ${target}`)

  const response = await fetch(`${RELEASE}/${spec.asset}`, { redirect: 'follow' })
  if (!response.ok) throw new Error(`Download failed: ${response.status} ${response.statusText}`)
  const archive = Buffer.from(await response.arrayBuffer())
  const digest = createHash('sha256').update(archive).digest('hex')
  if (digest !== spec.sha256) throw new Error(`Checksum mismatch for ${spec.asset}`)

  const temporary = await mkdtemp(join(tmpdir(), 'barn-ripgrep-'))
  try {
    const archivePath = join(temporary, spec.asset)
    await writeFile(archivePath, archive)
    const output = join(process.cwd(), 'resources', 'rg', target)
    await mkdir(output, { recursive: true })

    if (spec.asset.endsWith('.zip')) {
      const files = unzipSync(archive)
      const entry = Object.keys(files).find((path) => path.endsWith(`/${spec.binary}`) || path === spec.binary)
      if (entry === undefined) throw new Error(`rg.exe was not found in ${spec.asset}`)
      await copyFileFromBuffer(join(output, spec.binary), files[entry]!)
    } else {
      await extractTar({ file: archivePath, cwd: temporary })
      const found = await findFile(temporary, spec.binary)
      if (found === undefined) throw new Error(`rg was not found in ${spec.asset}`)
      await copyFile(found, join(output, spec.binary))
    }
    if (spec.binary === 'rg') await chmod(join(output, spec.binary), 0o755)
    console.log(`ripgrep ${VERSION} ready at ${join(output, spec.binary)}`)
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}

function valueAfter(args: string[], name: string): string | undefined {
  const index = args.indexOf(name)
  return index < 0 ? undefined : args[index + 1]
}

async function findFile(root: string, name: string): Promise<string | undefined> {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) {
      const nested = await findFile(path, name)
      if (nested !== undefined) return nested
    } else if (entry.isFile() && basename(path) === name) {
      const info = await stat(path)
      if (info.size > 0) return path
    }
  }
  return undefined
}

async function copyFileFromBuffer(path: string, data: Uint8Array): Promise<void> {
  await writeFile(path, data)
  await chmod(path, 0o755)
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
