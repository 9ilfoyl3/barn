import { createServer, type Server, type ServerResponse } from 'node:http'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { enterWorkspace } from './workspace'

test('isolates Session runtimes, contains a crash, and rehydrates from the durable transcript', async () => {
  const server = await startDelayedModelServer('Isolated task completed.', 2_000)
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Mock server did not bind')
  const userData = await mkdtemp(join(tmpdir(), 'barn-session-runtime-isolation-e2e-'))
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
      BARN_E2E: '1',
      BARN_TASK_SESSION_IDLE_MS: '600000',
    },
  })

  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await enterWorkspace(page)
    await page.evaluate(async (url) => {
      await window.barn.models.saveCustomProvider({
        id: 'isolation-provider',
        name: 'Isolation Provider',
        baseUrl: url,
        api: 'openai-completions',
        models: [{
          id: 'isolation-model',
          name: 'Isolation Model',
          contextWindow: 128_000,
          maxTokens: 8_000,
          reasoning: false,
          reasoningEfforts: [],
          input: ['text'],
        }],
      })
      await window.barn.models.saveCredential({ providerId: 'isolation-provider', apiKey: 'test-key' })
      await window.barn.models.setDefault({ providerId: 'isolation-provider', modelId: 'isolation-model' })
    }, `http://127.0.0.1:${address.port}/v1`)

    const [first, second] = await page.evaluate(async () => {
      const firstTask = await window.barn.tasks.create({
        title: 'Runtime A',
        origin: 'user',
        prompt: 'Complete runtime A.',
      })
      const secondTask = await window.barn.tasks.create({
        title: 'Runtime B',
        origin: 'user',
        prompt: 'Complete runtime B.',
      })
      return [firstTask, secondTask]
    })
    if (first === undefined || second === undefined) throw new Error('Tasks were not created')

    await expect.poll(async () => page.evaluate(async ({ firstId, secondId }: { firstId: string; secondId: string }) => {
      const [firstTask, secondTask] = await Promise.all([
        window.barn.tasks.get(firstId),
        window.barn.tasks.get(secondId),
      ])
      return [firstTask.status, secondTask.status]
    }, { firstId: first.id, secondId: second.id }), { timeout: 15_000 }).toEqual(['running', 'running'])

    const running = await page.evaluate(async ({ firstId, secondId }: { firstId: string; secondId: string }) => {
      const [firstTask, secondTask, diagnostics] = await Promise.all([
        window.barn.tasks.get(firstId),
        window.barn.tasks.get(secondId),
        window.barn.diagnostics.get(),
      ])
      return { firstTask, secondTask, runtimes: diagnostics.sessionRuntimeDetails }
    }, { firstId: first.id, secondId: second.id })
    const firstSessionId = running.firstTask.sessionId
    const secondSessionId = running.secondTask.sessionId
    expect(firstSessionId).toBeDefined()
    expect(secondSessionId).toBeDefined()
    if (firstSessionId === undefined || secondSessionId === undefined) throw new Error('Missing task Session')
    expect(firstSessionId).not.toBe(secondSessionId)
    const firstRuntime = running.runtimes.find((runtime) => runtime.sessionId === firstSessionId)
    const secondRuntime = running.runtimes.find((runtime) => runtime.sessionId === secondSessionId)
    expect(firstRuntime).toBeDefined()
    expect(secondRuntime).toBeDefined()
    expect(firstRuntime?.runtimeId).not.toBe(secondRuntime?.runtimeId)

    await app.evaluate(async (_electron, runtimeId) => {
      const bridge = globalThis as typeof globalThis & {
        barnTestKillRuntime?: (id: string) => Promise<boolean>
      }
      if (bridge.barnTestKillRuntime === undefined) throw new Error('Missing runtime test bridge')
      await bridge.barnTestKillRuntime(runtimeId)
    }, secondRuntime!.runtimeId)

    await expect.poll(async () => page.evaluate((taskId) => window.barn.tasks.get(taskId).then((task) => task.status), second.id), {
      timeout: 15_000,
    }).toBe('failed')
    await expect.poll(async () => page.evaluate((taskId) => window.barn.tasks.get(taskId).then((task) => task.status), first.id), {
      timeout: 15_000,
    }).toBe('completed')

    const recovered = await page.evaluate((sessionId) => window.barn.tasks.create({
      title: 'Recovered runtime B',
      origin: 'user',
      prompt: 'Continue from the durable transcript.',
      sessionId,
    }), secondSessionId)
    await expect.poll(async () => page.evaluate((taskId) => window.barn.tasks.get(taskId).then((task) => task.status), recovered.id), {
      timeout: 15_000,
    }).toBe('completed')

    await expect.poll(async () => page.evaluate(async (sessionId) => {
      const diagnostics = await window.barn.diagnostics.get()
      return diagnostics.sessionRuntimeDetails.some((runtime) => runtime.sessionId === sessionId)
    }, secondSessionId), { timeout: 5_000 }).toBe(true)
  } finally {
    await app.close()
    await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)))
  }
})

async function startDelayedModelServer(text: string, delayMs: number): Promise<Server> {
  const server = createServer((request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end()
      return
    }
    request.resume()
    request.on('end', () => {
      setTimeout(() => writeModelResponse(response, text), delayMs)
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return server
}

function writeModelResponse(response: ServerResponse, text: string): void {
  response.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })
  const base = {
    id: 'chatcmpl-isolation',
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: 'isolation-model',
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
