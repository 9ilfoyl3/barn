import { readFile, stat } from 'node:fs/promises'
import { createCanvas } from '@napi-rs/canvas'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'

export const MAX_VISUAL_DOCUMENT_BYTES = 100 * 1024 * 1024

export interface RenderedDocumentPage {
  page: number
  data: Uint8Array
  mimeType: 'image/png'
  width: number
  height: number
}

export interface RenderPdfPagesResult {
  pages: RenderedDocumentPage[]
  totalPages: number
  truncated: boolean
}

export interface RenderPdfPagesOptions {
  pages?: readonly number[]
  maxPages?: number
  maxDimension?: number
}

export async function renderPdfPages(
  path: string,
  options: RenderPdfPagesOptions = {},
): Promise<RenderPdfPagesResult> {
  const info = await stat(path)
  if (!info.isFile()) throw new Error(`Not a file: ${path}`)
  if (info.size > MAX_VISUAL_DOCUMENT_BYTES) throw new Error('PDF is too large to render')

  const data = new Uint8Array(await readFile(path))
  const task = getDocument({ data, useWorkerFetch: false, verbosity: 0 })
  const document = await task.promise
  try {
    const maxPages = Math.max(1, Math.min(options.maxPages ?? 3, 8))
    const requested = options.pages === undefined
      ? Array.from({ length: Math.min(maxPages, document.numPages) }, (_, index) => index + 1)
      : [...new Set(options.pages)].filter((page) => Number.isInteger(page) && page >= 1 && page <= document.numPages).slice(0, maxPages)
    if (requested.length === 0) throw new Error(`No valid pages requested; PDF has ${document.numPages} pages`)

    const maxDimension = Math.max(256, Math.min(options.maxDimension ?? 1_600, 4_096))
    const pages: RenderedDocumentPage[] = []
    for (const pageNumber of requested) {
      const page = await document.getPage(pageNumber)
      const base = page.getViewport({ scale: 1 })
      const scale = Math.min(2, maxDimension / Math.max(base.width, base.height))
      const viewport = page.getViewport({ scale })
      const width = Math.max(1, Math.floor(viewport.width))
      const height = Math.max(1, Math.floor(viewport.height))
      const canvas = createCanvas(width, height)
      const context = canvas.getContext('2d')
      await page.render({
        canvas: canvas as unknown as HTMLCanvasElement,
        canvasContext: context as unknown as CanvasRenderingContext2D,
        viewport,
      }).promise
      pages.push({
        page: pageNumber,
        data: new Uint8Array(canvas.toBuffer('image/png')),
        mimeType: 'image/png',
        width,
        height,
      })
    }
    return {
      pages,
      totalPages: document.numPages,
      truncated: requested.length < document.numPages || (options.pages?.length ?? 0) > requested.length,
    }
  } finally {
    await task.destroy()
  }
}
