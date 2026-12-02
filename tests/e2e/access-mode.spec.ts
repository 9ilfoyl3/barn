import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { enterWorkspace } from './workspace'

test('access mode sits beside attachments and model controls sit by send', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'barn-desktop-access-mode-'))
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

    const bar = page.locator('.barn-prompt-bar .prompt-bar__bar')
    const access = bar.getByRole('button', { name: 'Access' })
    await expect(access).toContainText('Recommended')

    const order = await bar.locator('button').evaluateAll((buttons) =>
      buttons.map((button) => button.getAttribute('aria-label') ?? button.textContent?.trim() ?? ''))
    expect(order.indexOf('Attach')).toBeLessThan(order.indexOf('Access'))
    expect(order.indexOf('Access')).toBeLessThan(order.indexOf('Choose model'))
    expect(order.indexOf('Choose model')).toBeLessThan(order.indexOf('Send message'))

    await access.click()
    await expect(page.getByRole('option', { name: /Recommended/ })).toBeVisible()
    await page.getByRole('option', { name: /Full access/ }).click()
    await expect(access).toContainText('Full access')
    await expect(access).toHaveAttribute('data-full', '')

    const model = bar.getByRole('button', { name: 'Choose model' })
    await model.click()
    const modelMenu = page.locator('.prompt-bar__menu[data-kind="model"]')
    await expect(modelMenu).toBeVisible()
    const [barBox, menuBox] = await Promise.all([bar.boundingBox(), modelMenu.boundingBox()])
    expect(barBox).not.toBeNull()
    expect(menuBox).not.toBeNull()
    expect(menuBox!.x).toBeGreaterThan(barBox!.x + barBox!.width / 2)
  } finally {
    await app.close()
  }
})
