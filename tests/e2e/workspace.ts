import { expect, type Page } from '@playwright/test'

/**
 * Fresh E2E profiles start on onboarding. Seed a local identity and suppress
 * the first-run tour so workspace-focused specs can start from a stable home.
 */
export async function enterWorkspace(page: Page): Promise<void> {
  if (await page.locator('.onboarding').isVisible().catch(() => false)) {
    await page.evaluate(() => {
      window.localStorage.setItem('barn.user-name', 'E2E User')
      window.localStorage.setItem('barn.home-tour-completed', 'true')
      window.localStorage.removeItem('barn.home-tour-pending')
    })
    await page.reload()
    await page.waitForLoadState('domcontentloaded')
  }
  await expect(page.locator('.app-shell')).toBeVisible()
}
