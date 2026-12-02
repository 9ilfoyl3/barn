import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { enterWorkspace } from './workspace'

test('keeps pending approvals above the composer with animated stack feedback', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'barn-approval-dock-e2e-'))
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

    const outcomes = await page.evaluate(async () => {
      const task = await window.barn.tasks.create({
        title: 'Review workspace commands',
        origin: 'user',
        status: 'proposed',
        prompt: 'Review the workspace commands.',
      })
      const first = await window.barn.permissions.request({
        kind: 'external-write',
        title: 'Approve first command',
        summary: 'Run the first workspace-changing command.',
        taskId: task.id,
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
      const second = await window.barn.permissions.request({
        kind: 'external-write',
        title: 'Approve second command',
        summary: 'Run the second workspace-changing command.',
        taskId: task.id,
      })
      return { first, second }
    })
    expect(outcomes.first.decision).toBe('approval_required')
    expect(outcomes.second.decision).toBe('approval_required')

    const dock = page.locator('.conversation-approval-dock')
    const cards = dock.locator('.task-approval-card')
    await expect(dock).toBeVisible()
    await expect(cards).toHaveCount(2)
    await expect(dock).toContainText('Approve first command')
    await expect(dock).toContainText('Approve second command')
    await expect(page.locator('.message-list .task-approval-card')).toHaveCount(0)
    const stackStyles = await dock.locator('.conversation-approval-stack').evaluate((element) => {
      const style = getComputedStyle(element)
      return { maxHeight: style.maxHeight, overflowY: style.overflowY }
    })
    expect(stackStyles).toEqual({ maxHeight: 'none', overflowY: 'visible' })

    const bounds = await page.evaluate(() => {
      const approval = document.querySelector('.conversation-approval-dock')!.getBoundingClientRect()
      const composer = document.querySelector('.barn-prompt-bar')!.getBoundingClientRect()
      return { approvalBottom: approval.bottom, composerTop: composer.top }
    })
    expect(bounds.approvalBottom).toBeLessThan(bounds.composerTop)

    await page.screenshot({ path: 'test-results/barn-approval-stack.png', fullPage: true })

    const firstApproval = cards.filter({ hasText: 'Approve first command' })
    await firstApproval.getByRole('button', { name: 'Approve', exact: true }).click()
    await expect(firstApproval).toHaveCount(0)
    await expect(cards).toHaveCount(1)
    await expect(cards).toBeVisible()
    await expect(cards).toContainText('Approve second command')
    await page.waitForTimeout(800)
    await expect(cards).toBeVisible()
    expect((await cards.boundingBox())?.height).toBeGreaterThan(100)
    await page.screenshot({ path: 'test-results/barn-approval-after-resolve.png', fullPage: true })
  } finally {
    await app.close()
  }
})
