import { createServer, type Server, type ServerResponse } from 'node:http'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { enterWorkspace } from './workspace'

test('runs queued tasks in the background and preserves their Session transcript', async () => {
  const server = await startMockModelServer('Background task completed.')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Mock server did not bind')
  const baseUrl = `http://127.0.0.1:${address.port}/v1`
  const userData = await mkdtemp(join(tmpdir(), 'barn-desktop-task-e2e-'))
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
    await page.evaluate(async (url) => {
      await window.barn.models.saveCustomProvider({
        id: 'task-provider',
        name: 'Task Provider',
        baseUrl: url,
        api: 'openai-completions',
        models: [{
          id: 'task-model',
          name: 'Task Model',
          contextWindow: 128_000,
          maxTokens: 8_000,
          reasoning: false,
          reasoningEfforts: [],
          input: ['text'],
        }],
      })
      await window.barn.models.saveCredential({ providerId: 'task-provider', apiKey: 'test-key' })
      await window.barn.models.setDefault({ providerId: 'task-provider', modelId: 'task-model' })
    }, baseUrl)

    const task = await page.evaluate(() => window.barn.tasks.create({
      title: 'Prepare a background summary',
      origin: 'user',
      prompt: 'Summarize the latest project notes in one paragraph.',
    }))
    await expect.poll(async () => page.evaluate(
      (taskId) => window.barn.tasks.get(taskId).then((current) => current.status),
      task.id,
    ), { timeout: 15_000 }).toBe('completed')

    const stored = await page.evaluate((taskId) => window.barn.tasks.get(taskId), task.id)
    expect(stored.sessionId).toBeDefined()
    const sessions = await page.evaluate(() => window.barn.sessions.list())
    expect(sessions).toHaveLength(1)
    expect(sessions[0]).toMatchObject({ id: stored.sessionId, title: 'Prepare a background summary' })
    const events = await page.evaluate((sessionId) => window.barn.sessions.getEvents(sessionId), stored.sessionId!)
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        actor: expect.objectContaining({ kind: 'agent' }),
        data: expect.objectContaining({
          message: expect.objectContaining({
            content: [expect.objectContaining({ type: 'text', text: 'Background task completed.' })],
          }),
        }),
      }),
    ]))

    const waiting = await page.evaluate(() => window.barn.tasks.create({
      title: 'Needs instructions',
      origin: 'user',
    }))
    await expect.poll(async () => page.evaluate(
      (taskId) => window.barn.tasks.get(taskId).then((current) => current.status),
      waiting.id,
    )).toBe('waiting')
    const waitingTask = await page.evaluate((taskId) => window.barn.tasks.get(taskId), waiting.id)
    expect(waitingTask).toMatchObject({
      waitingReason: 'input',
      detail: 'Add instructions before this task can run.',
    })
  } finally {
    await app.close()
    await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)))
  }
})

test('shows needs-you, in-progress, and completed task columns with usable actions', async () => {
  const server = await startMockModelServer('Task finished from the inbox.')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Mock server did not bind')
  const baseUrl = `http://127.0.0.1:${address.port}/v1`
  const userData = await mkdtemp(join(tmpdir(), 'barn-desktop-task-center-e2e-'))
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
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light' })
    await page.evaluate(async (url) => {
      await window.barn.models.saveCustomProvider({
        id: 'task-center-provider',
        name: 'Task Center Provider',
        baseUrl: url,
        api: 'openai-completions',
        models: [{
          id: 'task-center-model',
          name: 'Task Center Model',
          contextWindow: 128_000,
          maxTokens: 8_000,
          reasoning: false,
          reasoningEfforts: [],
          input: ['text'],
        }],
      })
      await window.barn.models.saveCredential({ providerId: 'task-center-provider', apiKey: 'test-key' })
      await window.barn.models.setDefault({ providerId: 'task-center-provider', modelId: 'task-center-model' })
    }, baseUrl)

    const proposed = await page.evaluate(() => window.barn.tasks.create({
      title: 'Review a suggested cleanup',
      origin: 'automation',
      status: 'proposed',
    }))
    const waiting = await page.evaluate(() => window.barn.tasks.create({
      title: 'Needs instructions',
      origin: 'user',
    }))
    const completed = await page.evaluate(() => window.barn.tasks.create({
      title: 'Finished background report',
      origin: 'user',
      prompt: 'Prepare the report.',
    }))
    await expect.poll(async () => page.evaluate(
      (taskId) => window.barn.tasks.get(taskId).then((task) => task.status),
      waiting.id,
    )).toBe('waiting')
    await expect.poll(async () => page.evaluate(
      (taskId) => window.barn.tasks.get(taskId).then((task) => task.status),
      completed.id,
    ), { timeout: 15_000 }).toBe('completed')
    await expect.poll(async () => page.evaluate(
      (taskId) => window.barn.tasks.get(taskId).then((task) => task.status),
      proposed.id,
    )).toBe('proposed')

    await page.locator('.task-nav-button').click()
    await expect(page.getByRole('heading', { name: 'All tasks', level: 1 })).toBeVisible()
    await expect(page.locator('.task-nav-count')).toHaveText('2')
    await expect(page.getByRole('heading', { name: 'Needs you', level: 2 })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'In progress', level: 2 })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Completed', level: 2 })).toBeVisible()
    await expect.poll(() => page.locator('.task-center-board-shell').evaluate((element) => (
      getComputedStyle(element).backgroundColor
    ))).toBe('rgb(255, 255, 255)')
    await page.screenshot({ path: 'test-results/barn-task-center.png', fullPage: true })

    await page.getByRole('button', { name: 'Filter tasks' }).click()
    await page.getByRole('menuitemradio', { name: /Completed/ }).click()
    await expect(page.getByRole('heading', { name: 'Completed', level: 1 })).toBeVisible()
    await page.getByRole('button', { name: 'Filter tasks' }).click()
    await page.getByRole('menuitemradio', { name: /All tasks/ }).click()

    const proposedRow = page.locator('.task-row', { hasText: 'Review a suggested cleanup' })
    await proposedRow.getByRole('button', { name: 'Add instructions' }).click()
    const editor = proposedRow.getByRole('textbox', { name: 'Task instructions' })
    await expect(editor).toBeFocused()
    await editor.fill('Review the files and remove only exact duplicates.')
    await proposedRow.getByRole('button', { name: 'Save and run' }).click()
    await expect(proposedRow.locator('.task-status')).toHaveText('Completed', { timeout: 15_000 })

    const completedRow = page.locator('.task-row', { hasText: 'Finished background report' })
    await completedRow.getByRole('button', { name: 'View details: Finished background report', exact: true }).click()
    await expect(page.locator('.task-detail-page')).toContainText('Task finished from the inbox.')
    await expect(page.getByRole('button', { name: /New session/i })).toHaveCount(0)
  } finally {
    await app.close()
    await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)))
  }
})


test('creates a new task from the task board and opens its detail page', async () => {
  const server = await startMockModelServer('New task completed.')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Mock server did not bind')
  const baseUrl = `http://127.0.0.1:${address.port}/v1`
  const userData = await mkdtemp(join(tmpdir(), 'barn-desktop-new-task-e2e-'))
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
    await page.evaluate(async (url) => {
      await window.barn.models.saveCustomProvider({
        id: 'new-task-provider',
        name: 'New Task Provider',
        baseUrl: url,
        api: 'openai-completions',
        models: [{
          id: 'new-task-model',
          name: 'New Task Model',
          contextWindow: 128_000,
          maxTokens: 8_000,
          reasoning: false,
          reasoningEfforts: [],
          input: ['text'],
        }],
      })
      await window.barn.models.saveCredential({ providerId: 'new-task-provider', apiKey: 'test-key' })
      await window.barn.models.setDefault({ providerId: 'new-task-provider', modelId: 'new-task-model' })
    }, baseUrl)

    await page.locator('.task-nav-button').click()
    await page.locator('.task-center-header').getByRole('button', { name: 'New task' }).click()
    const dialog = page.getByRole('dialog', { name: 'New task' })
    await dialog.getByRole('textbox', { name: 'Task name' }).fill('Draft launch note')
    await dialog.getByRole('textbox', { name: 'What should Barn do?' }).fill('Draft a short launch note.')
    await dialog.getByRole('button', { name: 'Create task' }).click()

    await expect(page.locator('.task-detail-page').getByRole('heading', { name: 'Draft launch note' })).toBeVisible()
    await expect.poll(async () => page.evaluate(async () => {
      const tasks = await window.barn.tasks.list()
      return tasks.find((task) => task.title === 'Draft launch note')?.status
    }), { timeout: 15_000 }).toBe('completed')
  } finally {
    await app.close()
    await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)))
  }
})

test('opens a task agent conversation with properties and accepts a follow-up message', async () => {
  const server = await startMockModelServer('Task detail agent reply.', 2_000)
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Mock server did not bind')
  const baseUrl = `http://127.0.0.1:${address.port}/v1`
  const userData = await mkdtemp(join(tmpdir(), 'barn-desktop-task-detail-e2e-'))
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
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light' })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.evaluate(async (url) => {
      await window.barn.models.saveCustomProvider({
        id: 'task-detail-provider',
        name: 'Task Detail Provider',
        baseUrl: url,
        api: 'openai-completions',
        models: [{
          id: 'task-detail-model',
          name: 'Task Detail Model',
          contextWindow: 128_000,
          maxTokens: 8_000,
          reasoning: false,
          reasoningEfforts: [],
          input: ['text'],
        }],
      })
      await window.barn.models.saveCredential({ providerId: 'task-detail-provider', apiKey: 'test-key' })
      await window.barn.models.setDefault({ providerId: 'task-detail-provider', modelId: 'task-detail-model' })
    }, baseUrl)

    const task = await page.evaluate(() => window.barn.tasks.create({
      title: 'Summarize the project notes',
      origin: 'user',
      prompt: 'Summarize the latest project notes in one paragraph.',
    }))
    await expect(page.locator('.assistant-live-activity')).toContainText('Working on task')
    await expect(page.locator('.assistant-live-activity')).toContainText('Summarize the project notes')
    await page.waitForTimeout(300)
    await page.screenshot({ path: 'test-results/barn-task-progress-orbs.png', fullPage: true })
    await expect.poll(async () => page.evaluate(
      (taskId) => window.barn.tasks.get(taskId).then((current) => current.status),
      task.id,
    ), { timeout: 15_000 }).toBe('completed')
    const completed = await page.evaluate((taskId) => window.barn.tasks.get(taskId), task.id)
    expect(completed.sessionId).toBeDefined()

    await page.locator('.task-nav-button').click()
    await page.locator('.task-row', { hasText: 'Summarize the project notes' })
      .getByRole('button', { name: 'View details: Summarize the project notes', exact: true })
      .click()

    const detail = page.locator('.task-detail-page')
    await expect(detail.getByRole('heading', { name: 'Summarize the project notes' })).toBeVisible()
    await expect(detail).toContainText('Summarize the latest project notes in one paragraph.')
    await expect(detail).toContainText('Task detail agent reply.')
    await expect(detail.locator('[data-actor-role="router"]')).toContainText('Router')
    await expect(detail.locator('[data-actor-role="router"] .task-detail-actor-avatar [data-barn-mark]')).toBeVisible()
    await expect(detail.locator('[data-actor-role="router"]')).toContainText('Summarize the latest project notes in one paragraph.')
    await expect(detail.locator('[data-actor-role="worker"]')).toContainText('Worker')
    await expect(detail.locator('[data-actor-role="worker"] .task-detail-actor-avatar [data-barn-mark]')).toBeVisible()
    await expect(detail.locator('.assistant-reply-run[data-guide="straight"]')).toHaveCount(1)
    await expect(detail.getByRole('complementary', { name: 'Properties' })).toContainText('Completed')
    await expect(detail.getByRole('complementary', { name: 'Properties' })).toContainText('Created from')
    const addTag = detail.getByRole('button', { name: 'Add tag' })
    await expect(addTag).toBeVisible()
    await expect(addTag).toHaveAttribute('data-beui-variant', 'ghost')
    await addTag.click()
    let tagMenu = detail.getByRole('menu', { name: 'Tags' })
    await expect(tagMenu).toBeVisible()
    for (const name of ['Work', 'Reminder', 'Important']) {
      await tagMenu.getByRole('menuitemcheckbox', { name }).click()
    }
    await addTag.click()
    await expect(tagMenu).toHaveCount(0)
    await addTag.click()
    tagMenu = detail.getByRole('menu', { name: 'Tags' })
    await expect(tagMenu).toBeVisible()
    const tagLayout = await detail.evaluate(() => {
      const properties = document.querySelector('.task-detail-properties-scroll')!.getBoundingClientRect()
      const menuElement = document.querySelector<HTMLElement>('.task-detail-tag-menu')!
      const menu = menuElement.getBoundingClientRect()
      const options = Array.from(document.querySelectorAll<HTMLElement>('.task-detail-tag-option')).map((option) => {
        const style = getComputedStyle(option)
        return {
          height: option.getBoundingClientRect().height,
          whiteSpace: style.whiteSpace,
          variant: option.dataset.beuiVariant,
        }
      })
      return { properties, menu, options, side: menuElement.dataset.side }
    })
    expect(tagLayout.menu.left).toBeGreaterThanOrEqual(tagLayout.properties.left)
    expect(tagLayout.menu.right).toBeLessThanOrEqual(tagLayout.properties.right)
    if (tagLayout.side === 'right') {
      expect(tagLayout.menu.left - tagLayout.properties.left).toBeGreaterThanOrEqual(8)
    } else {
      expect(tagLayout.properties.right - tagLayout.menu.right).toBeGreaterThanOrEqual(8)
    }
    for (const option of tagLayout.options) {
      expect(option.height).toBeLessThanOrEqual(31)
      expect(option.whiteSpace).toBe('nowrap')
      expect(option.variant).toBe('ghost')
    }
    await page.screenshot({ path: 'test-results/barn-task-detail-tags.png', fullPage: true })
    await addTag.click()
    await expect(tagMenu).toHaveCount(0)
    await page.screenshot({ path: 'test-results/barn-task-detail-agent-chat.png', fullPage: true })

    const composer = detail.getByRole('textbox', { name: 'Message task agent' })
    await composer.fill('Please continue with a short follow-up.')
    await page.evaluate((taskId) => {
      const state = window as unknown as { barnTaskProgress?: string[] }
      state.barnTaskProgress = []
      window.barn.tasks.onEvent((event) => {
        if (event.type === 'task.updated' && event.task.id === taskId) {
          state.barnTaskProgress?.push(event.task.status)
        }
      })
    }, task.id)
    await composer.press('Enter')
    const userMessage = detail.locator('.task-detail-message-list .chat-message.user[data-align="end"]')
    await expect(userMessage).toContainText('Please continue with a short follow-up.', { timeout: 500 })
    await page.waitForTimeout(300)
    await expect(detail.locator('[data-testid="task-live-assistant"]')).toContainText('Worker')
    await page.screenshot({ path: 'test-results/barn-task-detail-user-message.png', fullPage: true })
    const geometry = await detail.evaluate((root) => {
      const rect = (selector: string) => {
        const element = root.querySelector<HTMLElement>(selector)
        const box = element?.getBoundingClientRect()
        const style = element === undefined || element === null ? undefined : getComputedStyle(element)
        return box === undefined ? undefined : {
          left: box.left,
          right: box.right,
          width: box.width,
          paddingLeft: style?.paddingLeft,
          paddingRight: style?.paddingRight,
          marginLeft: style?.marginLeft,
          marginRight: style?.marginRight,
        }
      }
      return {
        thread: rect('.task-detail-thread'),
        list: rect('.task-detail-message-list'),
        assistant: rect('[data-actor-role="router"]'),
        actorName: rect('.task-detail-actor-name'),
        actorContent: rect('.task-detail-actor-copy .message-copy'),
        composerDock: rect('.task-detail-composer-dock'),
        composer: rect('.task-detail-prompt-input'),
        user: rect('.chat-message.user'),
      }
    })
    expect(geometry.assistant).toBeDefined()
    expect(geometry.actorName).toBeDefined()
    expect(geometry.actorContent).toBeDefined()
    expect(geometry.composer).toBeDefined()
    expect(geometry.user).toBeDefined()
    expect(Math.abs(geometry.assistant!.left - geometry.composer!.left)).toBeLessThanOrEqual(1)
    expect(Math.abs(geometry.composer!.right - geometry.user!.right)).toBeLessThanOrEqual(1)
    expect(Math.abs(geometry.actorName!.left - geometry.actorContent!.left)).toBeLessThanOrEqual(1)
    await expect(detail.locator('.assistant-reply-run[data-guide="anchored"]')).toHaveCount(1)
    await expect.poll(async () => page.evaluate(() => {
      const state = window as unknown as { barnTaskProgress?: string[] }
      return state.barnTaskProgress?.some((status) => status === 'queued' || status === 'running') ?? false
    }), { timeout: 5_000 }).toBe(true)
    await page.locator('.task-nav-button').click()
    await page.locator('.task-row', { hasText: 'Summarize the project notes' })
      .getByRole('button', { name: 'View details: Summarize the project notes', exact: true })
      .click()
    await expect.poll(async () => page.evaluate(
      (sessionId) => window.barn.sessions.getEvents(sessionId).then((events) => (
        JSON.stringify(events).includes('Please continue with a short follow-up.')
      )),
      completed.sessionId!,
    ), { timeout: 15_000 }).toBe(true)
    await expect.poll(async () => page.evaluate(
      (sessionId) => window.barn.sessions.getEvents(sessionId).then((events) => (
        JSON.stringify(events).match(/Task detail agent reply\./g)?.length ?? 0
      )),
      completed.sessionId!,
    ), { timeout: 15_000 }).toBeGreaterThanOrEqual(2)
    await expect.poll(async () => page.evaluate(
      (taskId) => window.barn.tasks.get(taskId).then((current) => current.status),
      task.id,
    ), { timeout: 15_000 }).toBe('completed')

    const taskThread = await page.evaluate(() => window.barn.threads.getSnapshot())
    const continuedTask = await page.evaluate((taskId) => window.barn.tasks.get(taskId), task.id)
    expect(continuedTask.sessionId).toBe(completed.sessionId)
    expect(taskThread.messages.some((message) => (
      message.role === 'user' && JSON.stringify(message.content).includes('Please continue with a short follow-up.')
    ))).toBe(false)
    expect(taskThread.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({
        role: 'assistant',
        metadata: expect.objectContaining({ taskId: task.id, taskResult: true, taskOutcome: 'completed' }),
      }),
    ]))
    await page.screenshot({ path: 'test-results/barn-task-detail-continued.png', fullPage: true })

    const progressSequence = await page.evaluate(() => {
      const state = window as unknown as { barnTaskProgress?: string[] }
      return state.barnTaskProgress ?? []
    })
    expect(progressSequence).toEqual(expect.arrayContaining(['queued', 'running', 'completed']))

    await page.locator('.app-rail-button', { hasText: 'Home' }).click()
    await expect(page.locator('.task-result-notice').last()).toContainText('Task detail agent reply.')
    await expect(page.locator('.task-result-notice')).toHaveCount(2)
    await expect(page.locator('.assistant-reply-run .task-result-message')).toHaveCount(0)
    await expect(page.locator('.chat-message.user', { hasText: 'Please continue with a short follow-up.' })).toHaveCount(0)
    const taskResultLayout = await page.evaluate(() => {
      const results = [...document.querySelectorAll<HTMLElement>('.task-result-notice')]
      const measure = (selector: string) => {
        const element = document.querySelector<HTMLElement>(selector)
        const rect = element?.getBoundingClientRect()
        return rect === undefined ? undefined : {
          width: rect.width,
          left: rect.left,
          right: rect.right,
          marginLeft: getComputedStyle(element!).marginLeft,
          marginRight: getComputedStyle(element!).marginRight,
          paddingLeft: getComputedStyle(element!).paddingLeft,
          paddingRight: getComputedStyle(element!).paddingRight,
        }
      }
      return {
        result: results.at(-1)?.getBoundingClientRect().width ?? 0,
        messageList: document.querySelector<HTMLElement>('.message-list')?.getBoundingClientRect().width ?? 0,
        composer: document.querySelector<HTMLElement>('.composer-dock')?.getBoundingClientRect().width ?? 0,
        promptBar: document.querySelector<HTMLElement>('.barn-prompt-bar')?.getBoundingClientRect().width ?? 0,
        resultRect: measure('.task-result-notice:last-of-type'),
        listRect: measure('.message-list'),
        dockRect: measure('.composer-dock'),
        promptRect: measure('.barn-prompt-bar'),
      }
    })
    const { resultRect, listRect, promptRect } = taskResultLayout
    expect(resultRect).toBeDefined()
    expect(listRect).toBeDefined()
    expect(promptRect).toBeDefined()
    expect(Math.abs(resultRect!.left - listRect!.left)).toBeLessThanOrEqual(8)
    expect(Math.abs(resultRect!.right - listRect!.right)).toBeLessThanOrEqual(8)
    expect(Math.abs(promptRect!.left - listRect!.left)).toBeLessThanOrEqual(9)
    expect(Math.abs(promptRect!.right - listRect!.right)).toBeLessThanOrEqual(9)
    await page.screenshot({ path: 'test-results/barn-task-result-notice.png', fullPage: true })
  } finally {
    await app.close()
    await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)))
  }
})

test('records a person approval without letting the renderer own Task completion', async () => {
  const server = await startMockModelServer('Approved task completed.')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Mock server did not bind')
  const baseUrl = `http://127.0.0.1:${address.port}/v1`
  const userData = await mkdtemp(join(tmpdir(), 'barn-desktop-approval-e2e-'))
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
    await page.evaluate(async (url) => {
      await window.barn.models.saveCustomProvider({
        id: 'approval-provider',
        name: 'Approval Provider',
        baseUrl: url,
        api: 'openai-completions',
        models: [{
          id: 'approval-model',
          name: 'Approval Model',
          contextWindow: 128_000,
          maxTokens: 8_000,
          reasoning: false,
          reasoningEfforts: [],
          input: ['text'],
        }],
      })
      await window.barn.models.saveCredential({ providerId: 'approval-provider', apiKey: 'test-key' })
      await window.barn.models.setDefault({ providerId: 'approval-provider', modelId: 'approval-model' })
    }, baseUrl)

    const task = await page.evaluate(() => window.barn.tasks.create({
      title: 'Send the approved draft',
      origin: 'user',
      status: 'proposed',
      prompt: 'Send the prepared draft.',
    }))
    const outcome = await page.evaluate((taskId) => window.barn.permissions.request({
      kind: 'external-write',
      title: 'Send draft',
      summary: 'Send the prepared draft externally.',
      taskId,
    }), task.id)
    expect(outcome.decision).toBe('approval_required')
    if (outcome.decision !== 'approval_required') throw new Error('approval expected')
    await expect.poll(async () => page.evaluate(
      (taskId) => window.barn.tasks.get(taskId).then((current) => current.status),
      task.id,
    )).toBe('waiting')

    await page.locator('.task-nav-button').click()
    const row = page.locator('.task-row', { hasText: 'Send the approved draft' })
    await expect(row).toContainText('Waiting')
    await expect(row).toContainText('Send the prepared draft externally.')
    await row.getByRole('button', { name: 'Approve', exact: true }).click()
    await expect(row.locator('.task-status')).toHaveText('Waiting')
    const approval = await page.evaluate(
      (approvalId) => window.barn.approvals.get(approvalId),
      outcome.approval.id,
    )
    expect(approval.status).toBe('approved')
    expect(approval.resolvedAt).toBeDefined()
    expect(await page.evaluate((taskId) => window.barn.tasks.get(taskId), task.id)).toMatchObject({
      status: 'waiting',
      waitingReason: 'approval',
      approvalId: outcome.approval.id,
    })
  } finally {
    await app.close()
    await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)))
  }
})

async function startMockModelServer(text: string, delayMs = 0): Promise<Server> {
  const server = createServer((request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end()
      return
    }
    request.resume()
    request.on('end', () => {
      if (delayMs > 0) setTimeout(() => writeTaskModelResponse(response, text), delayMs)
      else writeTaskModelResponse(response, text)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return server
}

function writeTaskModelResponse(response: ServerResponse, text: string): void {
  response.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })
  const base = {
    id: 'chatcmpl-task',
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: 'task-model',
  }
  response.write(`data: ${JSON.stringify({
    ...base,
    choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }],
  })}\n\n`)
  response.write(`data: ${JSON.stringify({
    ...base,
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 },
  })}\n\n`)
  response.end('data: [DONE]\n\n')
}
