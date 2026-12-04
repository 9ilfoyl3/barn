import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { enterWorkspace } from './workspace'

test.setTimeout(45_000)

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
    await page.setViewportSize({ width: 2048, height: 1203 })

    const outcomes = await page.evaluate(async () => {
      const task = await window.barn.tasks.create({
        title: 'Review workspace commands',
        origin: 'user',
        status: 'proposed',
        prompt: 'Review the workspace commands.',
      })
      await window.barn.threads.appendMessage({
        role: 'assistant',
        content: 'I created a task for the workspace review.',
        metadata: {
          taskRefs: [{ taskId: task.id, title: task.title, role: 'created' }],
        },
      })
      const approvals = []
      for (const index of ['first', 'second', 'third', 'fourth']) {
        approvals.push(await window.barn.permissions.request({
          kind: 'external-write',
          title: `Approve ${index} command`,
          summary: `Run the ${index} workspace-changing command.`,
          taskId: task.id,
        }))
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      return approvals
    })
    expect(outcomes).toHaveLength(4)
    expect(outcomes.every((outcome) => outcome.decision === 'approval_required')).toBe(true)

    const dock = page.locator('.conversation-approval-dock')
    const cards = dock.locator('.task-approval-card')
    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    await enterWorkspace(page)
    await expect(page.locator('.conversation-task-dock')).toHaveCount(0)
    await expect(dock).toBeVisible()
    await expect(cards).toHaveCount(3)
    await expect(dock).toContainText('Approve first command')
    expect(await cards.allTextContents()).toContainEqual(expect.stringContaining('Approve second command'))
    await expect(dock).toContainText('Approve third command')
    await expect(dock).not.toContainText('Approve fourth command')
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
    expect(await page.evaluate(() => {
      const conversation = document.querySelector<HTMLElement>('.conversation-view')!.getBoundingClientRect()
      const composerDock = document.querySelector<HTMLElement>('.composer-dock')!.getBoundingClientRect()
      const promptBar = document.querySelector<HTMLElement>('.barn-prompt-bar')!.getBoundingClientRect()
      const approvalDock = document.querySelector<HTMLElement>('.conversation-approval-dock')!.getBoundingClientRect()
      const surfaces = [composerDock, promptBar, approvalDock]
      return surfaces.every((surface) => (
        Math.abs(surface.left - conversation.left) <= 25
        && Math.abs(surface.right - conversation.right) <= 25
      )) && composerDock.width > conversation.width - 64
    })).toBe(true)

    await page.screenshot({ path: 'test-results/barn-approval-stack.png', fullPage: true })

    await page.evaluate(() => {
      const stack = document.querySelector('.conversation-approval-stack')
      if (stack === null) return
      const testWindow = window as typeof window & { maxApprovalCardCount?: number }
      testWindow.maxApprovalCardCount = stack.querySelectorAll('.task-approval-card').length
      const record = (): void => {
        testWindow.maxApprovalCardCount = Math.max(
          testWindow.maxApprovalCardCount ?? 0,
          stack.querySelectorAll('.task-approval-card').length,
        )
      }
      const observer = new MutationObserver(record)
      observer.observe(stack, { attributes: true, childList: true, subtree: true })
    })
    const firstApproval = cards.filter({ hasText: 'Approve first command' })
    await firstApproval.getByRole('button', { name: 'Approve', exact: true }).click()
    await expect(firstApproval).toHaveCount(0)
    await expect(dock).toContainText('Approve fourth command')
    await expect(cards).toHaveCount(3)
    expect(await cards.allTextContents()).toContainEqual(expect.stringContaining('Approve second command'))
    expect(await cards.allTextContents()).not.toContainEqual(expect.stringContaining('Approve first command'))
    expect(await page.evaluate(
      () => (window as typeof window & { maxApprovalCardCount?: number }).maxApprovalCardCount,
    )).toBe(3)
    await page.waitForTimeout(800)
    const frontCard = cards.first()
    await expect(frontCard).toBeVisible()
    expect((await frontCard.boundingBox())?.height).toBeGreaterThan(100)
    await page.screenshot({ path: 'test-results/barn-approval-after-resolve.png', fullPage: true })
  } finally {
    await app.close()
  }
})
