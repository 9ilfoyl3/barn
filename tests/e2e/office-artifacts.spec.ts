import { createServer, type Server } from 'node:http'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { _electron as electron, expect, test } from '@playwright/test'
import { enterWorkspace } from './workspace'

const execFileAsync = promisify(execFile)

test('creates, edits, renders, and exposes real Office artifacts', async () => {
  const server = await startOfficeModelServer()
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Mock server did not bind')
  const baseUrl = `http://127.0.0.1:${address.port}/v1`
  const userData = await mkdtemp(join(tmpdir(), 'barn-desktop-office-e2e-'))
  const workspacePath = join(userData, 'workspace')
  await mkdir(workspacePath, { recursive: true })
  const workspace = await realpath(workspacePath)
  const deck = join(workspace, 'board-deck.pptx')
  process.env.BARN_OFFICE_E2E_DECK = deck
  process.env.BARN_OFFICE_E2E_WORKSPACE = workspace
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
        id: 'office-provider',
        name: 'Office Provider',
        baseUrl: url,
        api: 'openai-responses',
        models: [{
          id: 'office-model',
          name: 'Office Model',
          contextWindow: 128_000,
          maxTokens: 8_000,
          reasoning: false,
          reasoningEfforts: [],
          input: ['text', 'image'],
        }],
      })
      await window.barn.models.saveCredential({ providerId: 'office-provider', apiKey: 'test-key' })
      await window.barn.models.setDefault({ providerId: 'office-provider', modelId: 'office-model' })
    }, baseUrl)

    const created = await page.evaluate(({ deck: outputPath, workspace: workingDirectory }) => window.barn.tasks.create({
      title: 'Create board deck',
      origin: 'user',
      prompt: `Create a two-slide PowerPoint at ${outputPath}, then inspect and render it before finishing.`,
      workingDirectory: workingDirectory,
    }), { deck, workspace })

    await expect.poll(async () => page.evaluate(
      (taskId) => window.barn.tasks.get(taskId).then((task) => task.status),
      created.id,
    ), { timeout: 60_000 }).toBe('completed')

    const createdTask = await page.evaluate((taskId) => window.barn.tasks.get(taskId), created.id)
    expect(createdTask.result?.artifacts).toEqual(expect.arrayContaining([`file:${deck}`]))
    expect((await stat(deck)).size).toBeGreaterThan(1_000)

    const bridgedAttachment = await page.evaluate(({ path }) => window.barn.sessions.attachPaths(crypto.randomUUID(), [path]), { path: deck })
    expect(bridgedAttachment[0]).toMatchObject({
      path: deck,
      kind: 'file',
    })
    expect(bridgedAttachment[0]?.previewPath).toBeDefined()
    expect(bridgedAttachment[0]?.previewPath).not.toBe(deck)

    const threadMessages = await page.evaluate(() => window.barn.threads.listMessages())
    const resultMetadata = threadMessages.map((message) => message.metadata.resultCard).filter(Boolean)
    expect(resultMetadata).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'file', title: 'board-deck.pptx' })]))

    // File result cards are temporarily hidden while their visual design is revised.
    await expect(page.locator('.assistant-result-file')).toHaveCount(0)
    await expect(page.getByText('Save As', { exact: true })).toHaveCount(0)

    await expect(page.evaluate((path) => window.barn.artifacts.reveal(path), deck)).resolves.toBeUndefined()

    const before = await stat(deck)
    const edited = await page.evaluate(({ deck: originalPath, workspace: workingDirectory }) => window.barn.tasks.create({
      title: 'Update the original deck',
      origin: 'user',
      prompt: 'Change the attached original PowerPoint and keep it at the same path.',
      workingDirectory: workingDirectory,
      attachments: [{
        name: 'board-deck.pptx',
        path: originalPath,
        size: 1,
        kind: 'file',
      }],
    }), { deck, workspace })

    await expect.poll(async () => page.evaluate(
      (taskId) => window.barn.tasks.get(taskId).then((task) => task.status),
      edited.id,
    ), { timeout: 60_000 }).toBe('completed')

    const editedTask = await page.evaluate((taskId) => window.barn.tasks.get(taskId), edited.id)
    expect(editedTask.result?.artifacts).toEqual(expect.arrayContaining([`file:${deck}`]))
    const after = await stat(deck)
    expect(after.mtimeMs).toBeGreaterThan(before.mtimeMs)

    const cli = join(process.cwd(), 'resources', 'officecli', `${process.platform}-${process.arch}`, process.platform === 'win32' ? 'officecli.exe' : 'officecli')
    const text = await execFileAsync(cli, ['view', deck, 'text', '--json'], {
      env: { ...process.env, OFFICECLI_SKIP_UPDATE: '1', OFFICECLI_NO_AUTO_RESIDENT: '1' },
    })
    expect(text.stdout).toContain('Updated in place')
  } finally {
    await app.close()
    delete process.env.BARN_OFFICE_E2E_DECK
    delete process.env.BARN_OFFICE_E2E_WORKSPACE
    await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)))
  }
})

async function startOfficeModelServer(): Promise<Server> {
  let requestCount = 0
  const server = createServer((request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/responses') {
      response.writeHead(404).end()
      return
    }
    request.resume()
    request.on('end', () => {
      requestCount += 1
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      })
      const deck = process.env.BARN_OFFICE_E2E_DECK
      const workspace = process.env.BARN_OFFICE_E2E_WORKSPACE
      if (deck === undefined || workspace === undefined) throw new Error('Office E2E paths were not configured')
      if (requestCount === 1) {
        sendFunctionCall(response, 'office_create', { format: 'pptx', path: deck }, 'office-create')
      } else if (requestCount === 2) {
        sendFunctionCall(response, 'office_apply', {
          path: deck,
          operations: [
            { command: 'add', parent: '/', type: 'slide', props: { title: 'Board update' } },
            { command: 'add', parent: '/slide[1]', type: 'shape', props: { text: 'Revenue grows', x: '2cm', y: '4cm' } },
            { command: 'add', parent: '/', type: 'slide', props: { title: 'Next steps' } },
          ],
        }, 'office-apply')
      } else if (requestCount === 3) {
        sendFunctionCall(response, 'office_inspect', { path: deck, mode: 'issues' }, 'office-inspect')
      } else if (requestCount === 4) {
        sendFunctionCall(response, 'office_render', { path: deck, pages: [1] }, 'office-render')
      } else if (requestCount === 5) {
        sendTextResponse(response, 'Created the board deck.')
      } else if (requestCount === 6) {
        sendFunctionCall(response, 'office_apply', {
          path: deck,
          operations: [
            { command: 'add', parent: '/slide[2]', type: 'shape', props: { text: 'Updated in place', x: '2cm', y: '7cm' } },
          ],
        }, 'office-inplace')
      } else if (requestCount === 7) {
        sendFunctionCall(response, 'office_inspect', { path: deck, mode: 'outline' }, 'office-outline')
      } else {
        sendTextResponse(response, 'Updated the original board deck in place.')
      }
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return server
}

function sendFunctionCall(
  response: import('node:http').ServerResponse,
  name: string,
  args: Record<string, unknown>,
  callId: string,
): void {
  const item = {
    id: `fc-${callId}`,
    type: 'function_call',
    status: 'completed',
    call_id: callId,
    name,
    arguments: JSON.stringify(args),
  }
  sendEvent(response, {
    type: 'response.created',
    response: { id: `resp-${callId}`, status: 'in_progress', output: [] },
  })
  sendEvent(response, {
    type: 'response.output_item.added',
    output_index: 0,
    item: { ...item, status: 'in_progress', arguments: '' },
  })
  sendEvent(response, {
    type: 'response.function_call_arguments.delta',
    output_index: 0,
    item_id: item.id,
    delta: item.arguments,
  })
  sendEvent(response, {
    type: 'response.function_call_arguments.done',
    output_index: 0,
    item_id: item.id,
    arguments: item.arguments,
  })
  sendEvent(response, { type: 'response.output_item.done', output_index: 0, item })
  sendEvent(response, {
    type: 'response.completed',
    response: {
      id: `resp-${callId}`,
      status: 'completed',
      output: [item],
      usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
    },
  })
  response.end('data: [DONE]\n\n')
}

function sendTextResponse(response: import('node:http').ServerResponse, text: string): void {
  const item = {
    id: 'message-office-done',
    type: 'message',
    status: 'completed',
    role: 'assistant',
    content: [{ type: 'output_text', text, annotations: [] }],
  }
  sendEvent(response, {
    type: 'response.created',
    response: { id: 'resp-office-done', status: 'in_progress', output: [] },
  })
  sendEvent(response, {
    type: 'response.output_item.added',
    output_index: 0,
    item: { ...item, status: 'in_progress', content: [] },
  })
  sendEvent(response, {
    type: 'response.output_text.delta',
    output_index: 0,
    item_id: item.id,
    content_index: 0,
    delta: text,
  })
  sendEvent(response, { type: 'response.output_item.done', output_index: 0, item })
  sendEvent(response, {
    type: 'response.completed',
    response: {
      id: 'resp-office-done',
      status: 'completed',
      output: [item],
      usage: { input_tokens: 20, output_tokens: 8, total_tokens: 28 },
    },
  })
  response.end('data: [DONE]\n\n')
}

function sendEvent(response: import('node:http').ServerResponse, event: Record<string, unknown>): void {
  response.write(`event: ${String(event.type)}\n`)
  response.write(`data: ${JSON.stringify(event)}\n\n`)
}
