import { createHash } from 'node:crypto'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { OFFICECLI_ASSETS, OFFICECLI_VERSION, type OfficeCliTarget } from './officecli-assets'

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const platform = valueAfter(args, '--platform') ?? process.platform
  const arch = valueAfter(args, '--arch') ?? process.arch
  const target = `${platform}-${arch}` as OfficeCliTarget
  const spec = OFFICECLI_ASSETS[target]
  if (spec === undefined) throw new Error(`No pinned OfficeCLI asset for ${target}`)

  const url = `https://github.com/iOfficeAI/OfficeCLI/releases/download/v${OFFICECLI_VERSION}/${spec.asset}`
  const response = await fetch(url, { redirect: 'follow' })
  if (!response.ok) throw new Error(`Download failed: ${response.status} ${response.statusText}`)
  const data = Buffer.from(await response.arrayBuffer())
  const digest = createHash('sha256').update(data).digest('hex')
  if (digest !== spec.sha256) throw new Error(`Checksum mismatch for ${spec.asset}`)

  const output = join(process.cwd(), 'resources', 'officecli', target)
  await mkdir(output, { recursive: true })
  const binary = join(output, spec.binary)
  await writeFile(binary, data)
  if (spec.binary === 'officecli') await chmod(binary, 0o755)
  console.log(`OfficeCLI ${OFFICECLI_VERSION} ready at ${binary}`)
}

function valueAfter(args: string[], name: string): string | undefined {
  const index = args.indexOf(name)
  return index < 0 ? undefined : args[index + 1]
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
