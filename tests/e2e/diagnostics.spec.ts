import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { enterWorkspace } from './workspace'

test('shows diagnostics and runs local maintenance', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'barn-desktop-diagnostics-e2e-'))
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
    await page.locator('.account-row').click()
    await page.getByRole('menuitem', { name: 'Settings' }).click()
    await page.getByRole('button', { name: 'Diagnostics', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Diagnostics', level: 1 })).toBeVisible()
    await expect(page.getByText('Database schema')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Agent Computer' })).toBeVisible()
    await expect(page.getByText('Built-in Browser')).toBeVisible()
    await expect(page.getByText('Secure VM')).toBeVisible()
    await expect(page.getByText('Your Computer')).toBeVisible()
    await page.getByRole('spinbutton', { name: 'Retention days' }).fill('30')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    const retentionToast = page.locator('[data-barn-toast-layer]').filter({ hasText: 'Retention setting saved.' })
    await expect(retentionToast).toBeVisible()
    const compactStatusIcon = retentionToast.locator('[data-animated-status-icon="checkCircle"]').last()
    await expect(compactStatusIcon).toBeVisible()
    await expect.poll(() => compactStatusIcon.evaluate((icon) => Math.round(icon.getBoundingClientRect().width)))
      .toBeGreaterThanOrEqual(20)
    const compactIconMetrics = await compactStatusIcon.evaluate((icon) => {
      const rect = icon.getBoundingClientRect()
      return {
        color: getComputedStyle(icon).color,
        width: Math.round(rect.width),
      }
    })
    const semanticColors = await page.evaluate(() => {
      const probe = document.createElement('span')
      document.body.append(probe)
      const colorFor = (token: string) => {
        probe.style.color = `var(${token})`
        return getComputedStyle(probe).color
      }
      const colors = {
        danger: colorFor('--danger'),
        green: colorFor('--green'),
      }
      probe.remove()
      return colors
    })
    expect(compactIconMetrics.color).toBe(semanticColors.green)
    await retentionToast.getByRole('region', { name: 'Notifications' }).hover()
    await expect(retentionToast.getByRole('button', { name: 'Dismiss notification' })).toBeVisible()
    await page.waitForTimeout(500)
    const expandedStatusIcon = retentionToast.locator('[data-animated-status-icon="checkCircle"]').last()
    await expect.poll(() => expandedStatusIcon.evaluate((icon) => Math.round(icon.getBoundingClientRect().width)))
      .toBeGreaterThanOrEqual(20)
    const expandedIconMetrics = await expandedStatusIcon.evaluate((icon) => {
      const rect = icon.getBoundingClientRect()
      return {
        color: getComputedStyle(icon).color,
        width: Math.round(rect.width),
      }
    })
    expect(expandedIconMetrics.color).toBe(compactIconMetrics.color)
    const toastPosition = await page.evaluate(() => {
      const layer = document.querySelector('[data-barn-toast-layer]')
      const island = layer?.querySelector('section[aria-label="Notifications"]')
      const islandRect = island?.getBoundingClientRect()
      if (!layer || !island || !islandRect) throw new Error('Notification island is missing')
      return {
        center: islandRect.left + islandRect.width / 2,
        top: islandRect.top,
        viewport: window.innerWidth,
      }
    })
    expect(Math.abs(toastPosition.center - toastPosition.viewport / 2)).toBeLessThan(2)
    expect(toastPosition.top).toBeGreaterThanOrEqual(60)
    expect(toastPosition.top).toBeLessThan(100)
    await page.getByRole('button', { name: 'Run cleanup' }).click()
    await expect(page.locator('[data-barn-toast-layer]').filter({ hasText: /Cleanup removed/ })).toBeVisible()
    await page.getByRole('spinbutton', { name: 'Retention days' }).fill('1')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    const errorStatusIcon = page.locator('[data-toast-status="error"] [data-animated-status-icon="alertCircle"]').last()
    await expect(errorStatusIcon).toBeVisible()
    await expect.poll(() => errorStatusIcon.evaluate((icon) => Math.round(icon.getBoundingClientRect().width)))
      .toBeGreaterThanOrEqual(20)
    const compactErrorMetrics = await errorStatusIcon.evaluate((icon) => {
      const rect = icon.getBoundingClientRect()
      return {
        color: getComputedStyle(icon).color,
        width: Math.round(rect.width),
      }
    })
    expect(compactErrorMetrics.color).toBe(semanticColors.danger)
    await page.locator('[data-barn-toast-layer]').getByRole('region', { name: 'Notifications' }).hover()
    await page.waitForTimeout(500)
    await expect.poll(() => errorStatusIcon.evaluate((icon) => Math.round(icon.getBoundingClientRect().width)))
      .toBeGreaterThanOrEqual(20)
    const expandedErrorMetrics = await errorStatusIcon.evaluate((icon) => ({
      color: getComputedStyle(icon).color,
      width: Math.round(icon.getBoundingClientRect().width),
    }))
    expect(expandedErrorMetrics.color).toBe(compactErrorMetrics.color)
    await page.waitForTimeout(600)
    await page.screenshot({ path: 'test-results/barn-diagnostics.png', fullPage: true })
  } finally {
    await app.close()
  }
})
