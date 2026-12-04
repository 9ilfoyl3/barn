import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { enterWorkspace } from './workspace'

test('registers a pasted document through the shared attachment path', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'barn-composer-paste-e2e-'))
  const documentPath = join(userData, 'offer.docx')
  await writeFile(documentPath, 'document fixture')
  const inheritedEnv = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  )
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...inheritedEnv,
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
      BARN_USER_DATA_DIR: userData,
      BARN_UI_LANGUAGE: 'en',
      BARN_E2E: '1',
    },
  })

  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await enterWorkspace(page)

    const attachment = await page.evaluate(async (path) => {
      const selected = await window.barn.sessions.attachPaths(crypto.randomUUID(), [path])
      return selected[0]
    }, documentPath)
    expect(attachment).toMatchObject({ name: 'offer.docx', path: documentPath, kind: 'file' })
    expect(attachment?.previewPath).toBeDefined()
    expect(await readFile(attachment!.previewPath!, 'utf8')).toBe('document fixture')
  } finally {
    await app.close()
  }
})
