import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { existsSync, statSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RipgrepSearch } from '../../src/main/search/ripgrep'

function findRipgrep(): string | undefined {
  if (process.env.BARN_RG_PATH !== undefined) return process.env.BARN_RG_PATH
  const binary = process.platform === 'win32' ? 'rg.exe' : 'rg'
  for (const part of (process.env.PATH ?? '').split(delimiter)) {
    const candidate = join(part, binary)
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  return undefined
}

const rg = findRipgrep()
const rgPath = rg ?? ''

describe.skipIf(rg === undefined)('RipgrepSearch', () => {
  it('lists files through rg while skipping generated and sensitive paths', async () => {
    const root = await mkdtemp(join(tmpdir(), 'barn-rg-find-'))
    await mkdir(join(root, 'docs'))
    await mkdir(join(root, 'node_modules', 'pkg'), { recursive: true })
    await writeFile(join(root, 'docs', 'contract.txt'), '劳动合同\n')
    await writeFile(join(root, 'docs', 'notes.md'), '# Notes\n')
    await writeFile(join(root, 'node_modules', 'pkg', 'index.js'), 'ignored\n')
    await writeFile(join(root, '.env'), 'TOKEN=secret\n')

    const search = new RipgrepSearch({ privateTempRoot: root, executablePath: rgPath })
    const result = await search.findFiles(root, {
      path: '.',
      pattern: '**/*.txt',
      includeDirectories: false,
      maxResults: 20,
    })

    expect(result).toMatchObject({
      content: [{ type: 'text', text: 'docs/contract.txt' }],
      details: { matches: 1, limitReached: false },
    })
  })

  it('searches text through rg with bounded results', async () => {
    const root = await mkdtemp(join(tmpdir(), 'barn-rg-search-'))
    await mkdir(join(root, 'docs'))
    await writeFile(join(root, 'docs', 'contract-a.txt'), '劳动合同 甲方 乙方\n')
    await writeFile(join(root, 'docs', 'contract-b.txt'), '劳动合同 签订\n')
    await writeFile(join(root, 'docs', 'other.txt'), 'nothing here\n')

    const search = new RipgrepSearch({ privateTempRoot: root, executablePath: rgPath })
    const result = await search.searchFiles(root, {
      path: '.',
      query: '劳动合同',
      literal: true,
      ignoreCase: false,
      context: 0,
      maxResults: 10,
    })

    expect(result).toMatchObject({
      details: { matches: 2, matchingFiles: 2, limitReached: false },
    })
    expect(result?.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('docs/contract-a.txt:1:劳动合同 甲方 乙方'),
    })
  })

  it('returns an empty result for no matches', async () => {
    const root = await mkdtemp(join(tmpdir(), 'barn-rg-empty-'))
    await writeFile(join(root, 'notes.txt'), 'hello\n')

    const search = new RipgrepSearch({ privateTempRoot: root, executablePath: rgPath })
    const result = await search.searchFiles(root, {
      path: '.',
      query: '不存在',
      literal: true,
      ignoreCase: false,
      context: 0,
      maxResults: 10,
    })

    expect(result).toMatchObject({
      content: [{ type: 'text', text: 'No matches for "不存在"' }],
      details: { matches: 0, matchingFiles: 0 },
    })
  })
})
