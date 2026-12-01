import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { enterWorkspace } from './workspace'

test('keeps the React Bits composer stable after typing, deleting, and expanding', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'barn-composer-input-e2e-'))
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
    await page.evaluate(async () => {
      await window.barn.threads.appendMessage({ role: 'user', content: '查看今天的科技新闻。', metadata: { routerRequestId: 'composer-spacing-r1' } })
      await window.barn.threads.appendMessage({ role: 'assistant', content: '这是今天的科技新闻摘要，用于检查输入框增高后的消息间距。', metadata: { routerRequestId: 'composer-spacing-r1' } })
    })
    await expect(page.locator('.chat-message.assistant')).toBeVisible()
    const editor = page.locator('.prompt-bar__input')
    const form = page.locator('.prompt-bar')

    const initial = await page.evaluate(() => {
      const editorRect = document.querySelector<HTMLElement>('.prompt-bar__input')!.getBoundingClientRect()
      const formRect = document.querySelector<HTMLElement>('.prompt-bar')!.getBoundingClientRect()
      const toolbarRect = document.querySelector<HTMLElement>('.prompt-bar__bar')!.getBoundingClientRect()
      return {
        editorHeight: editorRect.height,
        formHeight: formRect.height,
        toolbarHeight: toolbarRect.height,
      }
    })
    expect(initial.editorHeight).toBeGreaterThan(0)
    expect(initial.toolbarHeight).toBeGreaterThan(0)

    await editor.fill('')
    await editor.click()
    await page.keyboard.type('Read https://example.com/page, then summarize it.')
    await expect(page.locator('.prompt-editor-link')).toHaveText('https://example.com/page')
    await expect(page.locator('.prompt-editor-link-icon')).toBeVisible()
    await page.keyboard.press('Meta+Z')
    await expect(editor).toHaveText('')
    await page.keyboard.press('Shift+Meta+Z')
    await expect(editor).toHaveText('Read https://example.com/page, then summarize it.')
    await expect(page.locator('.prompt-editor-link')).toHaveText('https://example.com/page')
    await editor.fill('')

    for (let attempt = 0; attempt < 3; attempt++) {
      await editor.click()
      await page.keyboard.type(`第${attempt + 1}次输入稳定性测试`)
      await page.keyboard.press('Meta+A')
      await page.keyboard.press('Backspace')
      await expect(editor).toHaveText('')

      const afterDelete = await page.evaluate(() => {
        const editorElement = document.querySelector<HTMLElement>('.prompt-bar__input')!
        const formElement = document.querySelector<HTMLElement>('.prompt-bar')!
        return {
          editorHeight: editorElement.getBoundingClientRect().height,
          formHeight: formElement.getBoundingClientRect().height,
        }
      })
      expect(Math.abs(afterDelete.editorHeight - initial.editorHeight)).toBeLessThanOrEqual(1)
      expect(Math.abs(afterDelete.formHeight - initial.formHeight)).toBeLessThanOrEqual(1)
    }

    await editor.fill('输入框元素对齐检查')
    const oneLineHeight = await form.evaluate((element) => element.getBoundingClientRect().height)
    expect(Math.abs(oneLineHeight - initial.formHeight)).toBeLessThanOrEqual(1)

    await editor.fill('这是一段用于验证多行输入布局的较长内容。当文字换行以后，输入区域应该移动到上方，附件、模型和发送按钮移动到下方工具栏，并保持稳定。')
    await page.waitForTimeout(320)
    const multiline = await page.evaluate(() => {
      const editorRect = document.querySelector<HTMLElement>('.prompt-bar__input')!.getBoundingClientRect()
      const toolbarRect = document.querySelector<HTMLElement>('.prompt-bar__bar')!.getBoundingClientRect()
      const bubbleRect = document.querySelector<HTMLElement>('.chat-message.assistant')!.getBoundingClientRect()
      const promptRect = document.querySelector<HTMLElement>('.prompt-bar')!.getBoundingClientRect()
      return {
        editorBottom: editorRect.bottom,
        toolbarTop: toolbarRect.top,
        promptHeight: promptRect.height,
        messageGap: promptRect.top - bubbleRect.bottom,
      }
    })
    expect(multiline.promptHeight).toBeGreaterThan(initial.formHeight + 12)
    expect(multiline.toolbarTop).toBeGreaterThanOrEqual(multiline.editorBottom)
    expect(multiline.messageGap).toBeGreaterThanOrEqual(12)
    expect(multiline.messageGap).toBeLessThanOrEqual(32)
    await page.screenshot({ path: 'test-results/barn-composer-react-bits-multiline.png', fullPage: true })

    await page.keyboard.press('Meta+A')
    await page.keyboard.press('Backspace')
    await expect(editor).toHaveText('')
    await expect.poll(async () => form.evaluate((element) => element.getBoundingClientRect().height))
      .toBeLessThanOrEqual(initial.formHeight + 1)
    await page.screenshot({ path: 'test-results/barn-composer-react-bits-stable.png', fullPage: true })
  } finally {
    await app.close()
  }
})
