import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { extractDocumentText } from '../../src/main/documents/document-text'
import { minimalPdf } from '../fixtures/pdf'

describe('document text extraction', () => {
  it('extracts UTF-8 text and reports truncation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'barn-doc-text-'))
    const path = join(root, 'notes.md')
    await writeFile(path, '# Notes\n劳动合同\n')
    const result = await extractDocumentText(path, 5)
    expect(result).toMatchObject({ kind: 'text', hasText: true, truncated: true, text: '# Not' })
  })

  it('extracts text from a docx container', async () => {
    const root = await mkdtemp(join(tmpdir(), 'barn-doc-docx-'))
    const path = join(root, 'contract.docx')
    await writeFile(path, zipSync({
      'word/document.xml': strToU8('<w:document><w:body><w:p><w:r><w:t>劳动合同</w:t></w:r></w:p><w:p><w:r><w:t>甲方 乙方</w:t></w:r></w:p></w:body></w:document>'),
    }))
    const result = await extractDocumentText(path)
    expect(result).toMatchObject({ kind: 'docx', hasText: true })
    expect(result.text).toContain('劳动合同')
    expect(result.text).toContain('甲方 乙方')
  })

  it('extracts the text layer from a PDF', async () => {
    const root = await mkdtemp(join(tmpdir(), 'barn-doc-pdf-'))
    const path = join(root, 'contract.pdf')
    await writeFile(path, minimalPdf('Labor Contract'))
    const result = await extractDocumentText(path)
    expect(result).toMatchObject({ kind: 'pdf', hasText: true, pages: 1 })
    expect(result.text).toContain('Labor Contract')
  })
})
