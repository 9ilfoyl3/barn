import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { enterWorkspace } from './workspace'

test('routine and task lists share edge fades and reveal a partially visible card', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'barn-scroll-list-fades-e2e-'))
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
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]
      window?.setSize(1440, 720)
    })

    await page.evaluate(async () => {
      for (let index = 1; index <= 10; index++) {
        await window.barn.threads.appendMessage({
          role: 'assistant',
          content: `例程 ${index}：核对流水线与部署状态`,
          metadata: {
            routineDelivery: true,
            routineTitle: `例程 ${index}：核对流水线与部署状态`,
            routinePrompt: `这是第 ${index} 条例程的说明文案，用来验证卡片高度不足时的底部表现。`,
            routineRecurrence: 'daily',
          },
        })
      }
      for (let index = 1; index <= 10; index++) {
        await window.barn.tasks.create({
          title: `任务 ${index}：核对流水线与部署状态`,
          origin: 'user',
          status: 'proposed',
        })
      }
    })

    await expect(page.locator('.routine-card')).toHaveCount(10)
    await expect(page.locator('.task-rail-card')).toHaveCount(10)
    await page.waitForTimeout(350)

    const routineTop = page.locator('.routine-fade-top')
    const routineBottom = page.locator('.routine-fade-bottom')
    const taskTop = page.locator('.task-rail-fade-top')
    const taskBottom = page.locator('.task-rail-fade-bottom')

    // Both rails expose the same progressive edge fade, aligned to the same inset.
    for (const fade of [routineTop, routineBottom, taskTop, taskBottom]) {
      await expect(fade).toHaveCSS('right', '12px')
      await expect(fade).toHaveCSS('height', '36px')
    }
    await expect(routineTop).toHaveAttribute('data-visible', 'false')
    await expect(routineBottom).toHaveAttribute('data-visible', 'true')
    await expect(taskTop).toHaveAttribute('data-visible', 'false')
    await expect(taskBottom).toHaveAttribute('data-visible', 'true')

    for (const [scrollSelector, itemSelector] of [
      ['.routine-card-list', '.routine-card-list > .pop-list-item'],
      ['.task-rail-scroll', '.task-rail-scroll .pop-list-item'],
    ] as const) {
      const position = await page.locator(scrollSelector).evaluate((node) => ({
        scrollHeight: node.scrollHeight,
        clientHeight: node.clientHeight,
      }))
      expect(position.scrollHeight).toBeGreaterThan(position.clientHeight)

      // The card that is cut off by the viewport must render, not leave a gap.
      const partial = await page.evaluate(({ scrollSel, itemSel }) => {
        const scroll = document.querySelector(scrollSel)
        if (scroll === null) return null
        const bounds = scroll.getBoundingClientRect()
        for (const item of document.querySelectorAll(itemSel)) {
          const rect = item.getBoundingClientRect()
          const visible = Math.min(rect.bottom, bounds.bottom) - Math.max(rect.top, bounds.top)
          if (visible > 0 && visible < rect.height - 1) {
            return { opacity: Number(getComputedStyle(item).opacity), visible, height: rect.height }
          }
        }
        return null
      }, { scrollSel: scrollSelector, itemSel: itemSelector })
      expect(partial).not.toBeNull()
      expect(partial?.opacity).toBe(1)
    }

    await page.locator('.routine-card-list').evaluate((node) => { node.scrollTop = node.scrollHeight })
    await page.locator('.task-rail-scroll').evaluate((node) => { node.scrollTop = node.scrollHeight })
    await page.waitForTimeout(250)
    await expect(routineTop).toHaveAttribute('data-visible', 'true')
    await expect(routineBottom).toHaveAttribute('data-visible', 'false')
    await expect(taskTop).toHaveAttribute('data-visible', 'true')
    await expect(taskBottom).toHaveAttribute('data-visible', 'false')
    await page.screenshot({ path: 'test-results/barn-scroll-list-fades-bottom.png', fullPage: true })
  } finally {
    await app.close()
  }
})
