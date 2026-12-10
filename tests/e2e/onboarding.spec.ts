import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('creates a Barn identity on a single onboarding screen', async () => {
  test.setTimeout(60_000)
  const userData = await mkdtemp(join(tmpdir(), 'barn-desktop-onboarding-e2e-'))
  const inheritedEnv = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  )
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...inheritedEnv,
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
      BARN_USER_DATA_DIR: userData,
      BARN_UI_LANGUAGE: 'zh-CN',
    },
  })

  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')

    await expect(page.locator('.onboarding')).toBeVisible()
    await expect(page.locator('.onboarding')).toHaveCSS('overflow-y', 'hidden')
    await expect(page.locator('.onboarding__logo')).toBeVisible()
    expect(await page.locator('.onboarding__mark').evaluate((element) => element.getBoundingClientRect().width)).toBeGreaterThan(60)
    await expect(page.getByRole('heading', { name: '创建你的 Barn' })).toBeVisible()
    await expect(page.getByText('如何称呼你')).toBeVisible()
    const enter = page.getByRole('button', { name: '进入' })
    await expect(enter).toBeHidden()
    await expect(page.locator('.onboarding__name-field')).toBeVisible()
    await expect(page.locator('.onboarding__name-row')).toHaveCSS('width', '460px')

    await page.waitForTimeout(2200)
    await page.screenshot({ path: 'test-results/barn-onboarding-single-screen.png' })

    const nameInput = page.getByPlaceholder('输入你的称呼')
    await nameInput.fill('小林')
    await expect(enter).toBeVisible()
    await expect(enter).toBeEnabled()
    await expect(enter).toHaveCSS('border-radius', '999px')
    await expect(page.locator('.onboarding__name-field .barn-input-field')).toHaveCSS('border-radius', '999px')
    await expect(page.locator('.onboarding__name-row')).toHaveClass(/is-ready/)
    await expect(page.locator('[data-useanimations]')).toBeVisible()
    await page.waitForTimeout(700)
    await page.screenshot({ path: 'test-results/barn-onboarding-name.png' })
    await enter.click()

    await expect(page.locator('.app-shell')).toBeVisible()
    await expect(page.getByRole('heading', { name: /小林/ })).toBeVisible()
    await expect.poll(() => page.evaluate(() => window.localStorage.getItem('barn.user-name'))).toBe('小林')

    const tour = page.locator('.driver-popover.barn-tour-popover')
    await expect(tour).toBeVisible({ timeout: 5_000 })
    await expect(tour.locator('.driver-popover-title')).toHaveText('欢迎来到 Barn 工作台')
    await expect(page.locator('[data-tour="navigation"]')).toBeVisible()
    await expect(page.locator('.dock').first()).not.toHaveAttribute('data-hidden', '')
    await expect(page.locator('[data-tour="composer"]')).toBeVisible()
    await expect(page.locator('[data-tour="tasks"]')).toBeVisible()
    await page.screenshot({ path: 'test-results/barn-onboarding-home-tour.png' })

    const tourTitles = [
      '快速到达任何地方',
      '切换工作区',
      '从今天开始',
      '直接请 Barn 帮忙',
      '跟踪任务进展',
    ]
    const next = tour.locator('.driver-popover-next-btn')
    for (const [index, title] of tourTitles.entries()) {
      await next.click()
      await expect(tour.locator('.driver-popover-title')).toHaveText(title)
      await page.waitForTimeout(250)
      if (index === 0) await page.screenshot({ path: 'test-results/barn-home-tour-search.png' })
      if (index === tourTitles.length - 1) await page.screenshot({ path: 'test-results/barn-home-tour-tasks.png' })
    }

    await tour.locator('.driver-popover-close-btn').click()
    await expect(tour).toBeHidden()
    await expect.poll(() => page.evaluate(() => window.localStorage.getItem('barn.home-tour-pending'))).toBeNull()
    await expect.poll(() => page.evaluate(() => window.localStorage.getItem('barn.home-tour-completed'))).toBe('true')

    await page.getByRole('button', { name: '本地账户' }).click()
    await page.getByRole('menuitem', { name: '快速介绍' }).click()
    await expect(tour).toBeVisible({ timeout: 5_000 })
    await expect(tour.locator('.driver-popover-title')).toHaveText('欢迎来到 Barn 工作台')
    await tour.locator('.driver-popover-close-btn').click()
    await expect(tour).toBeHidden()

    await page.screenshot({ path: 'test-results/barn-onboarding-home.png' })
  } finally {
    await app.close()
  }
})
