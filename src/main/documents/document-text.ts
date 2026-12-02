import { readFile, stat } from 'node:fs/promises'
import { extname } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'

export type ExtractedDocumentKind = 'text' | 'pdf' | 'docx' | 'pptx' | 'xlsx' | 'unsupported'

export interface ExtractedDocumentText {
  text: string
  kind: ExtractedDocumentKind
  hasText: boolean
  truncated: boolean
  pages?: number
  size: number
}

export const MAX_DOCUMENT_TEXT_CHARS = 200_000
export const MAX_DOCUMENT_FILE_BYTES = 100 * 1024 * 1024

export async function extractDocumentText(
  path: string,
  maxChars = MAX_DOCUMENT_TEXT_CHARS,
): Promise<ExtractedDocumentText> {
  const info = await stat(path)
  if (!info.isFile()) throw new Error(`Not a file: ${path}`)
  if (info.size > MAX_DOCUMENT_FILE_BYTES) throw new Error('Document is too large to extract')

  const extension = extname(path).toLowerCase()
  if (TEXT_EXTENSIONS.has(extension)) {
    return textResult(await readFile(path, 'utf8'), 'text', info.size, maxChars)
  }

  const data = new Uint8Array(await readFile(path))
  if (extension === '.pdf') return pdfText(data, info.size, maxChars)
  if (extension === '.docx') return officeText(data, 'word/document.xml', 'docx', info.size, maxChars)
  if (extension === '.pptx') return presentationText(data, info.size, maxChars)
  if (extension === '.xlsx') return spreadsheetText(data, info.size, maxChars)

  return {
    text: '',
    kind: 'unsupported',
    hasText: false,
    truncated: false,
    size: info.size,
  }
}

const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.csv',
  '.tsv',
  '.json',
  '.jsonl',
  '.yaml',
  '.yml',
  '.xml',
  '.html',
  '.htm',
  '.log',
  '.rtf',
])

async function pdfText(data: Uint8Array, size: number, maxChars: number): Promise<ExtractedDocumentText> {
  const task = getDocument({ data, useWorkerFetch: false, verbosity: 0 })
  const document = await task.promise
  try {
    const chunks: string[] = []
    let length = 0
    let truncated = false
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
      const page = await document.getPage(pageNumber)
      const content = await page.getTextContent()
      const pageText = content.items
        .flatMap((item) => 'str' in item ? [item.str] : [])
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
      if (pageText === '') continue
      const next = `${pageText}\n`
      if (length + next.length > maxChars) {
        chunks.push(next.slice(0, Math.max(0, maxChars - length)))
        truncated = true
        break
      }
      chunks.push(next)
      length += next.length
    }
    return {
      text: normalizeText(chunks.join('')),
      kind: 'pdf',
      hasText: chunks.some((chunk) => chunk.trim() !== ''),
      truncated,
      pages: document.numPages,
      size,
    }
  } finally {
    await task.destroy()
  }
}

function officeText(
  data: Uint8Array,
  entry: string,
  kind: ExtractedDocumentKind,
  size: number,
  maxChars: number,
): ExtractedDocumentText {
  const files = unzipSync(data)
  const xml = files[entry]
  if (xml === undefined) return { text: '', kind, hasText: false, truncated: false, size }
  const text = strFromU8(xml)
    .replace(/<\/w:p>/g, '\n')
    .replace(/<w:tab\b[^>]*\/>/g, '\t')
    .replace(/<w:br\b[^>]*\/>/g, '\n')
  return textResult(stripXml(text), kind, size, maxChars)
}

function presentationText(data: Uint8Array, size: number, maxChars: number): ExtractedDocumentText {
  const files = unzipSync(data)
  const slides = Object.keys(files)
    .map((path) => ({ path, match: path.match(/^ppt\/slides\/slide(\d+)\.xml$/) }))
    .filter((item): item is { path: string; match: RegExpMatchArray } => item.match !== null)
    .toSorted((a, b) => Number(a.match[1]) - Number(b.match[1]))
  const text = slides.map((slide) => tagText(files[slide.path]!, 'a:t')).filter(Boolean).join('\n\n')
  return textResult(text, 'pptx', size, maxChars)
}

function spreadsheetText(data: Uint8Array, size: number, maxChars: number): ExtractedDocumentText {
  const files = unzipSync(data)
  const sharedXml = files['xl/sharedStrings.xml']
  const shared = sharedXml === undefined
    ? []
    : [...strFromU8(sharedXml).matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)]
        .map((match) => stripXml(match[1] ?? ''))
  const sheets = Object.keys(files)
    .filter((path) => /^xl\/worksheets\/sheet\d+\.xml$/.test(path))
    .toSorted((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  const lines: string[] = []
  for (const sheetPath of sheets) {
    const sheet = strFromU8(files[sheetPath]!)
    for (const row of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [...(row[1] ?? '').matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)]
      const values = cells.map((cell) => {
        const type = cell[1]?.match(/\bt="([^"]+)"/)?.[1]
        const value = stripXml(cell[2] ?? '').trim()
        return type === 's' ? shared[Number(value)] ?? '' : value
      })
      const line = values.join('\t')
      if (line.trim() !== '') lines.push(line)
    }
  }
  return textResult(lines.join('\n'), 'xlsx', size, maxChars)
}

function tagText(xml: Uint8Array | string, tag: string): string {
  const value = typeof xml === 'string' ? xml : strFromU8(xml)
  const pattern = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'g')
  return [...value.matchAll(pattern)].map((match) => stripXml(match[1] ?? '')).join(' ')
}

function textResult(text: string, kind: ExtractedDocumentKind, size: number, maxChars: number): ExtractedDocumentText {
  const normalized = normalizeText(text)
  const truncated = normalized.length > maxChars
  return {
    text: truncated ? normalized.slice(0, maxChars) : normalized,
    kind,
    hasText: normalized.length > 0,
    truncated,
    size,
  }
}

function stripXml(value: string): string {
  return decodeXml(value.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '))
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function normalizeText(value: string): string {
  return value.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}
