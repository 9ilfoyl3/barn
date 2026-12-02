import { createServer, type Server } from 'node:http'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { enterWorkspace } from './workspace'

test('streams a multi-turn conversation with attachments', async () => {
  let requestCount = 0
  const server = await startMockModelServer(() => {
    requestCount++
    return routerReplyDecision(`Barn reply ${requestCount}`)
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Mock server did not bind')
  const baseUrl = `http://127.0.0.1:${address.port}/v1`
  const userData = await mkdtemp(join(tmpdir(), 'barn-desktop-chat-e2e-'))
  const attachmentId = '9591d5dd-cd5d-497f-ab9a-255f015cbd2d'
  const attachmentPath = join(userData, 'workspace', `${attachmentId}-contract.pdf`)
  await mkdir(join(userData, 'workspace'), { recursive: true })
  await writeFile(attachmentPath, 'test attachment')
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
        id: 'mock-provider',
        name: 'Mock Provider',
        baseUrl: url,
        api: 'openai-completions',
        models: [{
          id: 'mock-model',
          name: 'Mock Model',
          contextWindow: 128_000,
          maxTokens: 8_000,
          reasoning: false,
          reasoningEfforts: [],
          input: ['text'],
        }],
      })
      await window.barn.models.saveCredential({
        providerId: 'mock-provider',
        apiKey: 'test-key',
      })
      await window.barn.models.setDefault({
        providerId: 'mock-provider',
        modelId: 'mock-model',
      })
    }, baseUrl)

    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, attachmentPath)

    await page.getByRole('button', { name: 'Attach', exact: true }).click()
    const attachMenu = page.getByRole('listbox', { name: 'Files and folders' })
    await attachMenu.getByRole('option', { name: /Files and folders/ }).click()
    await expect(page.locator('.prompt-bar__chip')).toContainText('contract.pdf')
    expect(await page.evaluate(() => window.barn.sessions.list())).toHaveLength(0)

    const composer = page.getByLabel('Message Barn')
    await composer.fill('Hello')
    await composer.press('Enter')

    await expect(page.getByText('Barn reply 1').last()).toBeVisible({ timeout: 15_000 })
    await expect(page.getByLabel('User message').getByText('Hello', { exact: true })).toBeVisible()
    await expect(page.locator('.message-attachment')).toContainText('contract.pdf')
    await expect(page.locator('.message-attachment')).not.toContainText(attachmentId)
    await expect(page.locator('.workspace-footer')).toHaveCount(0)
    await expect(page.getByText(attachmentPath, { exact: true })).toHaveCount(0)

    await composer.fill('Second turn')
    await composer.press('Enter')
    await expect(page.getByText('Barn reply 2').last()).toBeVisible({ timeout: 15_000 })
    await expect(page.getByLabel('User message').getByText('Second turn', { exact: true })).toBeVisible()
    const conversationLayout = await page.evaluate(() => {
      const surface = document.querySelector('.conversation-surface')!
      const view = document.querySelector('.conversation-view')!
      const dock = document.querySelector('.composer-dock')!
      const composerElement = document.querySelector('.prompt-bar')!
      const messageList = document.querySelector('.message-list')!
      const dockBackdrop = getComputedStyle(dock, '::before')
      return {
        surfaceRight: surface.getBoundingClientRect().right,
        viewRight: view.getBoundingClientRect().right,
        surfaceOverflowY: getComputedStyle(surface).overflowY,
        messageListOverflowY: getComputedStyle(messageList).overflowY,
        dockBackdropBackground: dockBackdrop.backgroundColor,
        dockBackdropBackgroundImage: dockBackdrop.backgroundImage,
        dockBackdropBottom: dockBackdrop.bottom,
        dockBackdropHeight: dockBackdrop.height,
        composerShadow: getComputedStyle(composerElement).boxShadow,
      }
    })
    expect(conversationLayout.surfaceRight).toBeCloseTo(conversationLayout.viewRight, 0)
    expect(conversationLayout.surfaceOverflowY).toBe('auto')
    expect(conversationLayout.messageListOverflowY).toBe('visible')
    expect(
      conversationLayout.dockBackdropBackground !== 'rgba(0, 0, 0, 0)'
      || conversationLayout.dockBackdropBackgroundImage !== 'none'
    ).toBe(true)
    expect(conversationLayout.dockBackdropBottom).toBe('0px')
    expect(Number.parseFloat(conversationLayout.dockBackdropHeight)).toBeGreaterThan(0)
    expect(conversationLayout.composerShadow).toBe('none')
    await page.screenshot({ path: 'test-results/barn-desktop-chat.png', fullPage: true })
  } finally {
    await app.close()
    await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)))
  }
})


test('selects a working directory and attaches a folder', async () => {
  let modelCalls = 0
  const server = await startMockModelServer(() => (
    modelCalls++ === 0 ? routerTaskDecision('Inspect the attached folder.') : 'Folder inspected.'
  ))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Mock server did not bind')
  const baseUrl = `http://127.0.0.1:${address.port}/v1`
  const userData = await mkdtemp(join(tmpdir(), 'barn-desktop-workspace-e2e-'))
  const workingDirectory = join(userData, 'selected-project')
  const attachmentFolder = join(userData, 'reference-folder')
  const pdfPath = join(userData, 'document.pdf')
  const imagePath = join(userData, 'preview.png')
  const textPath = join(userData, 'notes.md')
  await Promise.all([
    mkdir(workingDirectory, { recursive: true }),
    mkdir(attachmentFolder, { recursive: true }),
  ])
  await writeFile(join(workingDirectory, 'notes.txt'), 'working directory notes')
  await writeFile(join(attachmentFolder, 'reference.txt'), 'reference folder content')
  await writeFile(pdfPath, '%PDF-1.4 test')
  await writeFile(imagePath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'))
  await writeFile(textPath, '# Project notes\n\nReview the attached material before the meeting.\n')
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
        id: 'workspace-provider',
        name: 'Workspace Provider',
        baseUrl: url,
        api: 'openai-completions',
        models: [{
          id: 'workspace-model',
          name: 'Workspace Model',
          contextWindow: 128_000,
          maxTokens: 8_000,
          reasoning: false,
          reasoningEfforts: [],
          input: ['text'],
        }],
      })
      await window.barn.models.saveCredential({ providerId: 'workspace-provider', apiKey: 'test-key' })
      await window.barn.models.setDefault({ providerId: 'workspace-provider', modelId: 'workspace-model' })
    }, baseUrl)

    await app.evaluate(({ dialog }, paths) => {
      dialog.showOpenDialog = (async (_window: unknown, options: { title?: string }) => {
        if (options.title === 'Choose current working directory') {
          return { canceled: false, filePaths: [paths.working] }
        }
        if (options.title === 'Add files and folders') {
          return { canceled: false, filePaths: [paths.attachment, paths.pdf, paths.image, paths.text] }
        }
        return { canceled: true, filePaths: [] }
      }) as typeof dialog.showOpenDialog
    }, { working: workingDirectory, attachment: attachmentFolder, pdf: pdfPath, image: imagePath, text: textPath })

    await page.getByRole('button', { name: 'Files' }).click()
    await expect(page.locator('.composer-project')).toContainText('selected-project')
    await page.getByRole('button', { name: 'Attach', exact: true }).click()
    const addMenu = page.getByRole('listbox', { name: 'Files and folders' })
    await expect(addMenu).toBeVisible()
    const addMenuStyle = await addMenu.evaluate((element) => {
      const style = getComputedStyle(element)
      return { zIndex: style.zIndex }
    })
    expect(Number.parseInt(addMenuStyle.zIndex, 10)).toBeGreaterThan(0)
    await page.waitForTimeout(250)
    await page.screenshot({ path: 'test-results/barn-composer-add-menu.png', fullPage: true })
    await addMenu.getByRole('option', { name: /Files and folders/ }).click()
    const attachmentChips = page.locator('.prompt-bar__chip')
    await expect(attachmentChips).toHaveCount(4)
    await expect(attachmentChips).toContainText(['reference-folder', 'document.pdf', 'preview.png', 'notes.md'])
    await expect(addMenu).toHaveCount(0)
    await page.waitForTimeout(250)
    const composerAlignment = await page.evaluate(() => {
      const workspace = document.querySelector('.composer-project')!.getBoundingClientRect()
      const composer = document.querySelector('.prompt-bar')!.getBoundingClientRect()
      return { bottomGap: composer.top - workspace.bottom }
    })
    expect(composerAlignment.bottomGap).toBeCloseTo(8, 0)
    await page.screenshot({ path: 'test-results/barn-composer-directory.png', fullPage: true })

    const composer = page.getByLabel('Message Barn')
    await composer.fill('Inspect the attached folder.')
    await composer.press('Enter')
    await expect.poll(async () => page.evaluate(async () => (await window.barn.tasks.list())[0]?.status), { timeout: 15_000 }).toBe('completed')
    await page.locator('.task-rail-card').click()
    await expect(page.locator('.task-detail-page')).toContainText('Folder inspected.')

    const sessions = await page.evaluate(() => window.barn.sessions.list())
    expect(sessions[0]?.workingDirectory).toBe(workingDirectory)
    const events = await page.evaluate((sessionId) => window.barn.sessions.getEvents(sessionId), sessions[0]!.id)
    const userEvent = events.find((event) => (
      event.type === 'agent.message'
      && (event.actor.kind === 'user' || event.actor.id === 'router')
    ))
    if (userEvent === undefined) throw new Error('Task source message with attachments was not stored')
    expect(userEvent.data).toMatchObject({
      attachments: expect.arrayContaining([
        expect.objectContaining({ kind: 'directory', name: 'reference-folder' }),
        expect.objectContaining({ kind: 'file', name: 'document.pdf' }),
        expect.objectContaining({ kind: 'file', name: 'preview.png' }),
        expect.objectContaining({ kind: 'file', name: 'notes.md' }),
      ]),
    })
    const attachmentPath = (userEvent.data as { attachments: Array<{ path: string; name: string }> })
      .attachments.find((attachment) => attachment.name === 'reference-folder')!.path
    expect(await readFile(join(attachmentPath, 'reference.txt'), 'utf8')).toBe('reference folder content')

    await page.getByRole('button', { name: 'Home' }).click()
    await page.locator('.composer-project').hover()
    await expect(page.locator('.composer-project .delete-icon')).toBeVisible()
    await page.getByRole('button', { name: 'Clear current working directory' }).click()
    await expect(page.locator('.composer-project')).toBeHidden()
  } finally {
    await app.close()
    await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)))
  }
})

test('selects a configured model and reasoning effort from the composer', async () => {
  const requests: Array<Record<string, unknown>> = []
  const server = await startMockModelServer(() => routerReplyDecision('Reasoning reply'), requests)
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Mock server did not bind')
  const baseUrl = `http://127.0.0.1:${address.port}/v1`
  const userData = await mkdtemp(join(tmpdir(), 'barn-desktop-picker-e2e-'))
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
        id: 'reasoning-provider',
        name: 'Reasoning Provider',
        baseUrl: url,
        api: 'openai-completions',
        models: [
          {
            id: 'reasoning-model',
            name: 'Reasoning Model',
            contextWindow: 128_000,
            maxTokens: 8_000,
            reasoning: true,
            reasoningEfforts: ['low', 'high', 'max'],
            input: ['text'],
          },
          {
            id: 'fast-model',
            name: 'Fast Model',
            contextWindow: 64_000,
            maxTokens: 4_000,
            reasoning: false,
            reasoningEfforts: [],
            input: ['text'],
          },
        ],
      })
      await window.barn.models.saveCredential({
        providerId: 'reasoning-provider',
        apiKey: 'test-key',
      })
      await window.barn.models.setDefault({
        providerId: 'reasoning-provider',
        modelId: 'reasoning-model',
        reasoningEffort: 'high',
      })
    }, baseUrl)
    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    await enterWorkspace(page)

    const modelTrigger = page.getByRole('button', { name: 'Choose model' })
    await expect(modelTrigger).toContainText('Reasoning Model')
    await modelTrigger.click()
    const modelMenu = page.locator('.prompt-bar__menu[data-kind="model"]')
    await expect(modelMenu).toBeVisible()
    const bar = page.locator('.barn-prompt-bar .prompt-bar__bar')
    const [barBox, modelBox] = await Promise.all([bar.boundingBox(), modelMenu.boundingBox()])
    expect(barBox).not.toBeNull()
    expect(modelBox).not.toBeNull()
    expect(modelBox!.x).toBeGreaterThan(barBox!.x + barBox!.width / 2)
    await expect(modelMenu.getByRole('option')).toHaveCount(2)
    await modelMenu.getByRole('option', { name: /Fast Model/ }).click()
    await expect(modelTrigger).toContainText('Fast Model')
    await expect(page.getByRole('button', { name: 'Effort' })).toHaveCount(0)

    await modelTrigger.click()
    await modelMenu.getByRole('option', { name: /Reasoning Model/ }).click()
    const effortTrigger = page.getByRole('button', { name: 'Effort' })
    await expect(effortTrigger).toContainText('High')
    await effortTrigger.click()
    const effortDialog = page.locator('.prompt-bar__menu[data-kind="effort"]')
    await expect(effortDialog).toBeVisible()
    const effortBox = await effortDialog.boundingBox()
    expect(effortBox).not.toBeNull()
    expect(effortBox!.x).toBeGreaterThan(barBox!.x + barBox!.width / 2)
    const slider = effortDialog.getByRole('slider', { name: 'Effort' })
    await expect(slider).toHaveAttribute('aria-valuetext', 'High')
    await slider.focus()
    await page.keyboard.press('End')
    await expect(slider).toHaveAttribute('aria-valuetext', 'Max')
    await expect(effortTrigger).toContainText('Max')
    await page.keyboard.press('Escape')
    await expect(effortDialog).toHaveCount(0)

    const composer = page.locator('.prompt-bar__input')
    await composer.fill('Use max effort')
    await composer.press('Enter')
    await expect(page.getByText('Reasoning reply')).toBeVisible({ timeout: 15_000 })

    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      model: 'reasoning-model',
      reasoning_effort: 'max',
      stream: true,
    })
  } finally {
    await app.close()
    await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)))
  }
})

test('keeps Router execution activity out of the visible thread', async () => {
  const server = await startMockModelServer(() => routerReplyDecision('Router reply only.'))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Mock server did not bind')
  const userData = await mkdtemp(join(tmpdir(), 'barn-router-visible-e2e-'))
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
    await page.evaluate(async (baseUrl) => {
      await window.barn.models.saveCustomProvider({
        id: 'router-visible-provider',
        name: 'Router Visible Provider',
        baseUrl,
        api: 'openai-completions',
        models: [{
          id: 'router-visible-model',
          name: 'Router Visible Model',
          contextWindow: 128_000,
          maxTokens: 8_000,
          reasoning: false,
          reasoningEfforts: [],
          input: ['text'],
        }],
      })
      await window.barn.models.saveCredential({ providerId: 'router-visible-provider', apiKey: 'test-key' })
      await window.barn.models.setDefault({ providerId: 'router-visible-provider', modelId: 'router-visible-model' })
    }, `http://127.0.0.1:${address.port}/v1`)

    const composer = page.getByLabel('Message Barn')
    await composer.fill('Answer this directly.')
    await composer.press('Enter')

    await expect(page.getByText('Router reply only.')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.live-turn')).toHaveCount(0)
    await expect(page.locator('.agent-thinking-state')).toHaveCount(0)
    await expect(page.locator('.tool-group')).toHaveCount(0)
    await expect(page.locator('.barn-thinking-indicator')).toHaveCount(0)
    await page.screenshot({ path: 'test-results/barn-router-visible-thread.png', fullPage: true })
  } finally {
    await app.close()
    await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)))
  }
})

function routerReplyDecision(text: string): string {
  return JSON.stringify({
    tool: 'reply',
    arguments: { text },
    confidence: 0.99,
    rationaleCodes: ['e2e_direct_reply'],
  })
}

function routerTaskDecision(title: string): string {
  return JSON.stringify({
    tool: 'task.create',
    arguments: {
      title,
      objective: title,
      deliverable: 'Complete the requested task.',
      constraints: [],
      acceptanceCriteria: ['The requested task is completed.'],
      forbiddenActions: [],
      risk: 'none',
      expectedArtifacts: [],
    },
    confidence: 0.95,
    rationaleCodes: ['e2e_task'],
  })
}

async function startMockModelServer(
  nextReply: () => string,
  requests: Array<Record<string, unknown>> = [],
): Promise<Server> {
  const server = createServer((request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end()
      return
    }
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => { body += chunk })
    request.on('end', () => {
      if (body.length > 0) requests.push(JSON.parse(body) as Record<string, unknown>)
      const text = nextReply()
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      })
      const base = {
        id: `chatcmpl-${text}`,
        object: 'chat.completion.chunk',
        created: Math.floor(Date.now() / 1000),
        model: 'mock-model',
      }
      response.write(`data: ${JSON.stringify({
        ...base,
        choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }],
      })}\n\n`)
      response.write(`data: ${JSON.stringify({
        ...base,
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 },
      })}\n\n`)
      response.end('data: [DONE]\n\n')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return server
}
