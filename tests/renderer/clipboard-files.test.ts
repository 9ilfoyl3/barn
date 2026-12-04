import { describe, expect, it } from 'vitest'
import { clipboardFiles } from '../../src/renderer/clipboard-files'

function file(name: string, options: { type?: string; lastModified?: number } = {}): File {
  return new File(['content'], name, {
    type: options.type ?? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    lastModified: options.lastModified ?? 1,
  })
}

function clipboard(input: {
  files?: File[]
  items?: Array<{ kind: string; getAsFile(): File | null }>
}): DataTransfer {
  return {
    files: input.files ?? [],
    items: input.items ?? [],
  } as unknown as DataTransfer
}

describe('clipboardFiles', () => {
  it('reads files exposed by Finder through clipboard files', () => {
    const copied = file('offer.docx')
    expect(clipboardFiles(clipboard({ files: [copied] }))).toEqual([copied])
  })

  it('falls back to file items when the files list is empty', () => {
    const copied = file('offer.docx')
    expect(clipboardFiles(clipboard({
      items: [{ kind: 'file', getAsFile: () => copied }],
    }))).toEqual([copied])
  })

  it('deduplicates a file exposed through both clipboard representations', () => {
    const copied = file('offer.docx')
    expect(clipboardFiles(clipboard({
      files: [copied],
      items: [{ kind: 'file', getAsFile: () => copied }],
    }))).toHaveLength(1)
  })

  it('ignores text items and returns no files for plain text', () => {
    expect(clipboardFiles(clipboard({
      items: [{ kind: 'string', getAsFile: () => null }],
    }))).toEqual([])
    expect(clipboardFiles(null)).toEqual([])
  })
})
