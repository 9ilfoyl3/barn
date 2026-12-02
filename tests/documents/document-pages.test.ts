import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { renderPdfPages } from '../../src/main/documents/document-pages'
import { minimalPdf } from '../fixtures/pdf'

describe('PDF visual rendering', () => {
  it('renders selected pages as PNG images for multimodal input', async () => {
    const root = await mkdtemp(join(tmpdir(), 'barn-doc-pages-'))
    const path = join(root, 'contract.pdf')
    await writeFile(path, minimalPdf('Labor Contract'))

    const result = await renderPdfPages(path, { pages: [1], maxDimension: 900 })

    expect(result).toMatchObject({ totalPages: 1 })
    expect(result.pages).toHaveLength(1)
    expect(result.pages[0]).toMatchObject({ page: 1, mimeType: 'image/png' })
    expect(result.pages[0]!.data.length).toBeGreaterThan(1_000)
    expect(result.pages[0]!.width).toBeLessThanOrEqual(900)
    expect(result.pages[0]!.height).toBeLessThanOrEqual(900)
  })
})
