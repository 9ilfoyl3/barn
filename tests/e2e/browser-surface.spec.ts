import { createServer, type Server } from 'node:http'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { enterWorkspace } from './workspace'

test('opens a real browser split without mounting an idle agent screen', async () => {
  const fixture = await startBrowserFixture()
  const address = fixture.server.address()
  if (address === null || typeof address === 'string') throw new Error('Browser fixture did not bind')
  const fixtureUrl = `http://127.0.0.1:${address.port}/`
  const userData = await mkdtemp(join(tmpdir(), 'barn-desktop-browser-e2e-'))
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
    },
  })

  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await enterWorkspace(page)
    await expect(page.getByTestId('agent-screen')).toHaveCount(0)
    await expect(page.getByTestId('browser-panel')).toHaveCount(0)
    await expect(page.locator('.app-shell')).not.toHaveClass(/sidebar-collapsed/)
    await expect(page.locator('.workspace-header .browser-toggle')).toBeVisible()

    await page.locator('.workspace-header').getByRole('button', { name: 'Open browser' }).click()
    const panel = page.getByTestId('browser-panel')
    await expect(panel).toBeVisible()
    await expect(page.getByTestId('agent-screen')).toHaveCount(0)
    await expect(page.getByTestId('workspace-shell')).toHaveClass(/browser-open/)
    await expect(page.getByRole('button', { name: 'Choose working folder' })).toHaveCount(0)
    await expect(page.locator('.app-shell')).not.toHaveClass(/sidebar-collapsed/)
    const browserToggle = page.locator('.workspace-header .browser-toggle')
    await expect(browserToggle).toBeVisible()
    await expect(browserToggle).toHaveAttribute('aria-pressed', 'true')
    await expect(browserToggle).toHaveClass(/active/)
    const accentColor = await page.evaluate(() => {
      const probe = document.createElement('span')
      probe.style.color = 'var(--accent)'
      document.body.append(probe)
      const color = getComputedStyle(probe).color
      probe.remove()
      return color
    })
    await page.mouse.move(320, 500)
    await page.waitForTimeout(200)
    await expect(browserToggle).toHaveCSS('color', accentColor)
    await expect(browserToggle).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(panel.getByRole('button', { name: 'Close browser' })).toHaveCount(0)
    await expect(page.locator('.browser-newtab')).toBeVisible()
    await expect(page.locator('.today-home-column')).toHaveCount(0)
    await expect(page.locator('.task-rail')).toHaveCount(0)
    await expect(page.getByTestId('workspace-shell')).toHaveCSS('border-radius', '16px')
    await expect(panel).toHaveCSS('border-left-width', '0px')
    await expect(page.locator('.browser-newtab-search input')).toHaveAttribute('placeholder', 'Search files or enter a URL')
    await expect(page.locator('.browser-newtab-grid button')).toHaveCount(2)
    await expect(page.locator('.browser-topbar .browser-tab')).toHaveCount(1)

    const divider = page.getByTestId('browser-pane-divider')
    const dividerLine = divider.locator('.home-pane-divider-line')
    await expect(dividerLine).toHaveCSS('opacity', '0')
    const dividerBox = await divider.boundingBox()
    if (dividerBox === null) throw new Error('Browser divider is not visible')
    await page.mouse.move(dividerBox.x + dividerBox.width / 2, dividerBox.y + dividerBox.height / 2)
    await expect.poll(() => dividerLine.evaluate((node) => getComputedStyle(node).opacity)).toBe('1')

    const initialPanelWidth = (await panel.boundingBox())?.width ?? 0
    await page.mouse.down()
    await page.mouse.move(dividerBox.x + dividerBox.width / 2 - 72, dividerBox.y + dividerBox.height / 2, { steps: 4 })
    await page.mouse.up()
    await expect.poll(async () => (await panel.boundingBox())?.width ?? 0).toBeGreaterThan(initialPanelWidth + 48)

    const addressInput = page.getByRole('textbox', { name: 'Browser address' })
    await addressInput.fill(fixtureUrl)
    await addressInput.press('Enter')
    await expect(page.locator('.browser-tab.active .browser-tab-select')).toContainText('Barn Browser Fixture', { timeout: 10_000 })
    await expect.poll(async () => page.evaluate(() => window.barn.browser.getState())).toMatchObject({
      open: true,
      visible: true,
      title: 'Barn Browser Fixture',
      url: fixtureUrl,
    })
    const captured = await page.evaluate(() => window.barn.browser.capture())
    expect(captured).toMatch(/^data:image\/png;base64,/)
    const nativeViews = await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]
      return window?.contentView.children.map((view) => ({
        bounds: view.getBounds(),
        visible: view.getVisible(),
      }))
    })
    expect(nativeViews?.some((view) => view.visible && view.bounds.width > 300 && view.bounds.height > 300)).toBe(true)
    await page.screenshot({ path: 'test-results/barn-browser-surface.png', fullPage: true })
    await expect(panel.getByRole('button', { name: 'Site information' })).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Bookmark page' })).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Show latest download' })).toBeVisible()
    await expect(panel.getByRole('button', { name: 'More browser actions' })).toBeVisible()

    await panel.getByRole('button', { name: 'New tab' }).click()
    const suggestionInput = page.getByRole('textbox', { name: 'Browser address' })
    await suggestionInput.focus()
    await suggestionInput.fill('Barn')
    const suggestions = page.locator('.browser-newtab-suggestions')
    await expect(suggestions).toBeVisible()
    await expect(suggestions).toContainText('Barn Browser Fixture')
    await expect(suggestions).toContainText('Search the web')
    await page.screenshot({ path: 'test-results/barn-browser-search-suggestions.png', fullPage: true })

    await browserToggle.click()
    await expect(page.getByTestId('browser-panel')).toHaveCount(0)
    await expect(page.getByTestId('agent-screen')).toHaveCount(0)
    await expect(browserToggle).toBeVisible()
    await expect(browserToggle).toHaveAttribute('aria-pressed', 'false')
    await expect(browserToggle).not.toHaveClass(/active/)
    await expect(page.locator('.app-shell')).not.toHaveClass(/sidebar-collapsed/)
    await expect.poll(async () => page.evaluate(() => window.barn.browser.getState())).toMatchObject({
      open: false,
      visible: false,
    })
    await page.screenshot({ path: 'test-results/barn-browser-closed.png', fullPage: true })

    await expect(page.evaluate(() => window.barn.browser.navigate('file:///etc/passwd'))).rejects.toThrow(/not allowed/i)
    await expect(page.evaluate(() => window.barn.browser.navigate('http://169.254.169.254/latest/meta-data'))).rejects.toThrow(/not allowed/i)
  } finally {
    await app.close()
    await new Promise<void>((resolve, reject) => fixture.server.close((error) => error === undefined ? resolve() : reject(error)))
  }
})

async function startBrowserFixture(): Promise<{ server: Server }> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end('<!doctype html><html><head><title>Barn Browser Fixture</title></head><body><h1>Browser ready</h1><p>Real Electron browser content.</p></body></html>')
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return { server }
}
