import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { enterWorkspace } from './workspace'

test('model settings follows overview, provider, and connection steps', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'barn-desktop-model-wizard-'))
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
    await enterWorkspace(page)
    await page.locator('.account-row').click()
    await page.getByRole('menuitem', { name: '设置' }).click()
    await page.getByRole('button', { name: '模型', exact: true }).click()

    await expect(page.getByRole('heading', { name: '模型与 API', level: 1 })).toBeVisible()
    await expect(page.getByText('已配置模型')).toBeVisible()
    await page.screenshot({ path: 'test-results/barn-models-overview-zh.png', fullPage: true })

    await page.getByRole('button', { name: '添加提供商' }).click()
    await expect(page.getByRole('heading', { name: '选择供应商' })).toBeVisible()
    await page.screenshot({ path: 'test-results/barn-models-providers-zh.png', fullPage: true })

    await page.getByRole('button', { name: 'OpenAI', exact: true }).click()
    await expect(page.getByRole('heading', { name: '连接 OpenAI' })).toBeVisible()
    await expect(page.getByLabel('API 密钥')).toBeVisible()
    await expect(page.getByRole('button', { name: '连接', exact: true })).toBeDisabled()
    await page.screenshot({ path: 'test-results/barn-models-connect-zh.png', fullPage: true })

    await page.getByLabel('API 密钥').fill('sk-test-only')
    await expect(page.getByRole('button', { name: '连接', exact: true })).toBeEnabled()

    await page.getByRole('button', { name: '选择供应商' }).click()
    await page.getByRole('button', { name: '自定义提供商' }).click()
    await expect(page.getByRole('heading', { name: '添加模型提供商' })).toBeVisible()

    const presetLayout = await page.evaluate(() => {
      const card = document.querySelector<HTMLElement>('.preset-card')
      const form = document.querySelector<HTMLElement>('.custom-provider-scroll > .form-grid')
      if (card === null || form === null) throw new Error('Custom provider form is missing')
      const cardRect = card.getBoundingClientRect()
      const childBottom = Math.max(...Array.from(card.children, (child) => child.getBoundingClientRect().bottom))
      return {
        cardHeight: cardRect.height,
        cardBottom: cardRect.bottom,
        childBottom,
        formTop: form.getBoundingClientRect().top,
      }
    })
    expect(presetLayout.cardHeight).toBeGreaterThan(60)
    expect(presetLayout.childBottom).toBeLessThanOrEqual(presetLayout.cardBottom + 1)
    expect(presetLayout.formTop).toBeGreaterThanOrEqual(presetLayout.cardBottom)

    await page.locator('.preset-card').click()
    await expect(page.locator('.form-grid input').nth(1)).toHaveValue('Volcengine Ark')
    await expect(page.getByRole('button', { name: '保存', exact: true })).toBeEnabled()

    await page.evaluate(() => {
      window.scrollTo(0, 0)
      document.querySelector<HTMLElement>('.custom-provider-scroll')?.scrollTo(0, 0)
    })
    await page.locator('.form-grid input').nth(2).fill('http://127.0.0.1:9/v1')
    await page.locator('.form-grid input').nth(3).fill('test-only-key')
    await expect(page.getByRole('button', { name: '测试连接', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: '测试连接', exact: true }).click()
    const testAlert = page.locator('[data-slot="alert"][data-variant="destructive"]')
    await expect(testAlert).toBeVisible()
    await expect(testAlert).toContainText('连接失败，请检查网络、地址、鉴权和模型')
    await expect(testAlert).toContainText('OpenAI Responses')
    await expect(testAlert).toContainText('http://127.0.0.1:9/v1')
    await expect(testAlert).not.toContainText('Connection error.')
    await expect(page.locator('.custom-provider-result > [data-slot="alert"]')).toHaveCount(1)
    await testAlert.scrollIntoViewIfNeeded()
    await expect(page.getByRole('button', { name: '测试连接', exact: true })).toBeEnabled()
    const customProviderLayout = await page.evaluate(() => {
      const modelCard = document.querySelector<HTMLElement>('.model-editor-card')
      const defaultModelForm = document.querySelectorAll<HTMLElement>('.form-grid')[1]
      const result = document.querySelector<HTMLElement>('.custom-provider-result')
      const actions = document.querySelector<HTMLElement>('.form-actions-content')
      if (modelCard === null || defaultModelForm === undefined || result === null || actions === null) {
        throw new Error('Custom provider layout is incomplete')
      }
      const rect = (element: HTMLElement) => {
        const bounds = element.getBoundingClientRect()
        return { left: bounds.left, width: bounds.width, top: bounds.top }
      }
      const modelRect = rect(modelCard)
      return {
        model: modelRect,
        defaults: rect(defaultModelForm),
        result: rect(result),
        actions: rect(actions),
      }
    })
    for (const section of [
      customProviderLayout.defaults,
      customProviderLayout.result,
      customProviderLayout.actions,
    ]) {
      expect(Math.abs(section.left - customProviderLayout.model.left)).toBeLessThanOrEqual(1)
      expect(Math.abs(section.width - customProviderLayout.model.width)).toBeLessThanOrEqual(1)
    }
    expect(customProviderLayout.result.top - customProviderLayout.defaults.top).toBeGreaterThan(16)
    await page.screenshot({ path: 'test-results/barn-models-custom-provider-zh.png', fullPage: true })

    await page.getByRole('button', { name: '提供商' }).click()
    await expect(page.getByText('Volcengine Ark', { exact: true })).toHaveCount(0)
  } finally {
    await app.close()
  }
})
