import { execFile } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { mkdir, mkdtemp, readdir, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { _electron as electron, expect, test } from '@playwright/test'
import { routerTaskDecisionJson } from './router-test-helpers'
import { enterWorkspace } from './workspace'

const execFileAsync = promisify(execFile)
const officeCli = join(
  process.cwd(),
  'resources',
  'officecli',
  `${process.platform}-${process.arch}`,
  process.platform === 'win32' ? 'officecli.exe' : 'officecli',
)

test.setTimeout(120_000)

test('edits an attached Office original through the normal chat and Task path', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'barn-office-attachment-edit-'))
  await mkdir(join(userData, 'workspace'), { recursive: true })
  const workspace = await realpath(join(userData, 'workspace'))
  const source = join(workspace, 'wordExample.docx')
  const officeEnv = { ...process.env, OFFICECLI_SKIP_UPDATE: '1', OFFICECLI_NO_AUTO_RESIDENT: '1' }
  await execFileAsync(officeCli, ['create', source, '--json'], { env: officeEnv })
  await execFileAsync(officeCli, ['add', source, '/body', '--type', 'paragraph', '--prop', 'text=原始正文内容', '--json'], { env: officeEnv })

  const server = await startMockModelServer(source)
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Mock server did not bind')
  const baseUrl = `http://127.0.0.1:${address.port}/v1`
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
    await page.evaluate(async (url) => {
      await window.barn.models.saveCustomProvider({
        id: 'office-attachment-provider',
        name: 'Office Attachment Provider',
        baseUrl: url,
        api: 'openai-responses',
        models: [{
          id: 'office-attachment-model',
          name: 'Office Attachment Model',
          contextWindow: 128_000,
          maxTokens: 8_000,
          reasoning: false,
          reasoningEfforts: [],
          input: ['text', 'image'],
        }],
      })
      await window.barn.models.saveCredential({ providerId: 'office-attachment-provider', apiKey: 'test-key' })
      await window.barn.models.setDefault({ providerId: 'office-attachment-provider', modelId: 'office-attachment-model' })
    }, baseUrl)
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, source)

    await page.getByRole('button', { name: '附件', exact: true }).click()
    const attachMenu = page.getByRole('listbox', { name: '文件和文件夹' })
    await attachMenu.getByRole('option', { name: /文件和文件夹/ }).click()
    await expect(page.getByRole('listitem').filter({ hasText: 'wordExample.docx' })).toBeVisible()

    const composer = page.getByLabel('给 Barn 发消息')
    await composer.fill('帮我将这份文档的内容修改成123123123123123123567')
    await composer.press('Enter')

    await expect.poll(async () => page.evaluate(async () => (await window.barn.tasks.list())[0]?.status), {
      timeout: 30_000,
    }).toBe('completed')

    const result = await execFileAsync(officeCli, ['view', source, 'text', '--json'], { env: officeEnv })
    expect(result.stdout).toContain('123123123123123123567')
    expect((await readdir(workspace)).filter((name) => name.endsWith('.docx'))).toEqual(['wordExample.docx'])
  } finally {
    await app.close()
    await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)))
  }
})

async function startMockModelServer(source: string): Promise<Server> {
  let requestCount = 0
  const server = createServer((request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/responses') {
      response.writeHead(404).end()
      return
    }
    request.resume()
    request.on('end', () => {
      requestCount++
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      })
      if (requestCount === 1) {
        sendTextResponse(response, routerTaskDecisionJson(
          '修改附件文档内容',
          '直接把附件原文件正文修改为指定字符串。',
          'local_write',
        ))
      } else if (requestCount === 2) {
        sendFunctionCall(response, 'office_apply', {
          path: source,
          operations: [{
            command: 'set',
            path: '/body/p[@paraId=00100000]',
            props: { text: '123123123123123123567' },
          }],
        }, 'office-attachment-edit')
      } else if (requestCount === 3) {
        sendFunctionCall(response, 'office_inspect', { path: source, mode: 'annotated' }, 'office-attachment-inspect')
      } else {
        sendTextResponse(response, '已直接修改附件原文件。')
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
  sendEvent(response, { type: 'response.created', response: { id: `resp-${callId}`, status: 'in_progress', output: [] } })
  sendEvent(response, { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', arguments: '' } })
  sendEvent(response, { type: 'response.function_call_arguments.delta', output_index: 0, item_id: item.id, delta: item.arguments })
  sendEvent(response, { type: 'response.function_call_arguments.done', output_index: 0, item_id: item.id, arguments: item.arguments })
  sendEvent(response, { type: 'response.output_item.done', output_index: 0, item })
  sendEvent(response, {
    type: 'response.completed',
    response: { id: `resp-${callId}`, status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } },
  })
  response.end('data: [DONE]\n\n')
}

function sendTextResponse(response: import('node:http').ServerResponse, text: string): void {
  const item = {
    id: 'message-office-attachment-done',
    type: 'message',
    status: 'completed',
    role: 'assistant',
    content: [{ type: 'output_text', text, annotations: [] }],
  }
  sendEvent(response, { type: 'response.created', response: { id: 'resp-office-attachment-done', status: 'in_progress', output: [] } })
  sendEvent(response, { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } })
  sendEvent(response, { type: 'response.output_text.delta', output_index: 0, item_id: item.id, content_index: 0, delta: text })
  sendEvent(response, { type: 'response.output_item.done', output_index: 0, item })
  sendEvent(response, {
    type: 'response.completed',
    response: { id: 'resp-office-attachment-done', status: 'completed', output: [item], usage: { input_tokens: 20, output_tokens: 8, total_tokens: 28 } },
  })
  response.end('data: [DONE]\n\n')
}

function sendEvent(response: import('node:http').ServerResponse, event: Record<string, unknown>): void {
  response.write(`event: ${String(event.type)}\n`)
  response.write(`data: ${JSON.stringify(event)}\n\n`)
}
