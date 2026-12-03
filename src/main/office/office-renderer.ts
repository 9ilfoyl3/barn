import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import { assertOfficeFormat, type OfficeCliService, type OfficeRenderOptions } from './officecli-service'
import { OfficeError } from './office-errors'

export interface RenderedOfficePage {
  page: number
  data: Buffer
  width: number
  height: number
}

export interface RenderedOfficePages {
  pages: RenderedOfficePage[]
  totalPages: number
}

export class OfficeRenderer {
  constructor(
    private readonly office: OfficeCliService,
    private readonly privateTempRoot: string,
  ) {}

  async renderPages(path: string, options: OfficeRenderOptions = {}, signal?: AbortSignal): Promise<RenderedOfficePages> {
    assertOfficeFormat(path)
    const requested = options.pages?.length
      ? [...new Set(options.pages)].slice(0, options.maxPages ?? 8)
      : Array.from({ length: options.maxPages ?? 1 }, (_, index) => index + 1)
    const directory = await mkdtemp(join(this.privateTempRoot, 'office-render-'))
    try {
      const pages: RenderedOfficePage[] = []
      for (const page of requested) {
        signal?.throwIfAborted()
        const htmlPath = await this.office.renderHtml({
          path,
          page,
          ...(signal === undefined ? {} : { signal }),
        })
        try {
          const image = await this.capture(htmlPath, options.maxWidth ?? 1_600)
          pages.push({ page, ...image })
        } finally {
          await rm(htmlPath, { force: true })
        }
      }
      return { pages, totalPages: requested.length }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }

  private async capture(htmlPath: string, width: number): Promise<{ data: Buffer; width: number; height: number }> {
    const window = new BrowserWindow({
      show: false,
      width,
      height: Math.max(720, Math.round(width * 0.75)),
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        partition: `office-preview-${randomUUID()}`,
      },
    })
    try {
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      window.webContents.on('will-attach-webview', (event) => event.preventDefault())
      window.webContents.session.webRequest.onBeforeRequest((details, callback) => {
        callback({
          cancel: !(details.url.startsWith('file:')
            || details.url.startsWith('data:')
            || details.url.startsWith('blob:')
            || details.url.startsWith('about:')),
        })
      })
      await window.loadFile(htmlPath)
      await window.webContents.executeJavaScript('document.fonts ? document.fonts.ready.then(() => true) : true')
      await new Promise((resolve) => setTimeout(resolve, 250))
      const image = await window.webContents.capturePage()
      const size = image.getSize()
      return { data: image.toPNG(), width: size.width, height: size.height }
    } catch (error) {
      throw new OfficeError('render_unavailable', 'Barn could not render this Office file.', error)
    } finally {
      window.destroy()
    }
  }
}
