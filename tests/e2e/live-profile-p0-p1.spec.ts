import { access, mkdir, readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { _electron as electron, chromium, expect, test } from '@playwright/test'
import { enterWorkspace } from './workspace'

const realUserData = process.env.BARN_REAL_USER_DATA_DIR
const realRepoPath = process.env.BARN_REAL_REPO_PATH
const liveGroupId = process.env.BARN_REAL_DINGTALK_GROUP_ID
const liveCdpUrl = process.env.BARN_LIVE_CDP_URL

test.skip(
  realUserData === undefined || realRepoPath === undefined || liveGroupId === undefined,
  'Set BARN_REAL_USER_DATA_DIR, BARN_REAL_REPO_PATH, and BARN_REAL_DINGTALK_GROUP_ID to test the real profile',
)
test.setTimeout(240_000)

test('uses real profile config for path-only folders and semantic connector gating', async () => {
  const profile = realUserData!
  const repoPath = realRepoPath!
  const groupId = liveGroupId!
  const attachmentsRoot = join(profile, 'workspace', 'attachments')
  await mkdir(attachmentsRoot, { recursive: true })
  const beforeSessions = new Set(await readdir(attachmentsRoot))
  const inheritedEnv = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  )
  const browser = liveCdpUrl === undefined ? undefined : await chromium.connectOverCDP(liveCdpUrl)
  const app = browser === undefined
    ? await electron.launch({
        args: ['.'],
        env: {
          ...inheritedEnv,
          ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
          BARN_USER_DATA_DIR: profile,
          BARN_E2E: '1',
          BARN_UI_LANGUAGE: 'en',
        },
      })
    : undefined

  try {
    const page = browser === undefined
      ? await app!.firstWindow({ timeout: 120_000 })
      : browser.contexts().flatMap((context) => context.pages())
          .find((candidate) => candidate.url().includes('out/renderer/index.html'))
    if (page === undefined) throw new Error('Barn has no renderer page')
    await page.waitForLoadState('domcontentloaded')
    await enterWorkspace(page)

    const attachStartedAt = Date.now()
    const attached = await page.evaluate(async (selectedPath) => {
      const sessionId = crypto.randomUUID()
      const attachments = await window.barn.sessions.attachPaths(sessionId, [selectedPath])
      return { sessionId, attachments }
    }, repoPath)
    expect(Date.now() - attachStartedAt).toBeLessThan(10_000)
    expect(attached.attachments).toMatchObject([{
      name: basename(repoPath),
      path: repoPath,
      kind: 'directory',
    }])
    expect(attached.attachments[0]?.previewPath).toBeUndefined()

    expect(beforeSessions.has(attached.sessionId)).toBe(false)
    await expect(access(join(attachmentsRoot, attached.sessionId))).rejects.toMatchObject({ code: 'ENOENT' })

    const connector = await page.evaluate(async () => (
      await window.barn.connectors.list()
    ).find((entry) => entry.kind === 'dingtalk' && entry.status === 'ready'))
    if (connector === undefined) throw new Error('The real profile has no ready DingTalk connector')

    const source = await page.evaluate(async ({ connectorId, conversationId }) => (
      window.barn.connectorSources.create({
        name: 'Live semantic verification',
        config: {
          kind: 'dingtalk',
          connectorId,
          conversationId,
          targetLabel: '司法标品研发团队',
          keywords: [],
          trigger: {
            actors: [],
            keywords: [],
            mentionMe: true,
            semantic: {
              query: '涉及代码、接口、缺陷、部署、日志、模型或技术实现的问题',
              minConfidence: 0.65,
            },
          },
          events: ['messages'],
          pollSeconds: 3_600,
          origin: 'router',
          purpose: 'analysis',
          mode: 'active',
          instruction: 'Only surface code-related messages or messages that mention me. Give a decision recommendation.',
        },
      })
    ), { connectorId: connector.id, conversationId: groupId })

    try {
      await expect.poll(async () => page.evaluate(async (sourceId) => {
        await window.barn.connectorSources.pollNow()
        return (await window.barn.connectorSources.listEvents(sourceId, 100)).length
      }, source.id), { timeout: 60_000 }).toBeGreaterThan(0)
      const events = await page.evaluate((sourceId) => window.barn.connectorSources.listEvents(sourceId, 100), source.id)
      expect(events.some((event) => event.summary.includes('Mentions: you'))).toBe(true)

      const result = await page.evaluate(async ({ connectorId, conversationId }) => (
        window.barn.connectors.call({
          connectorId,
          capability: 'dingtalk.messageList',
          arguments: { conversationId, direction: 'older', limit: 100 },
        })
      ), { connectorId: connector.id, conversationId: groupId })
      if (result.kind !== 'result') throw new Error('DingTalk message read was not executed')
      const messages: Array<{
        id: string
        provider: string
        title: string
        text: string
        summary: string
        actor?: string
        mentionsMe: boolean
      }> = recordsFrom(result.value)
        .flatMap((message) => {
          const text = typeof message.text === 'string' ? message.text : undefined
          if (text === undefined) return []
          const actor = typeof message.sender === 'string' ? message.sender : undefined
          return [{
            id: String(message.messageId ?? message.id ?? text),
            provider: 'dingtalk',
            title: text.slice(0, 120),
            text,
            summary: text,
            ...(actor === undefined ? {} : { actor }),
            mentionsMe: text.includes('@成佳铭'),
          }]
        })
      const technical = messages.find((message) => /超时|接口|部署|日志|模型|代码|需求/.test(message.text))
      const casual = messages.find((message) => message.text.includes('会议室'))
        ?? messages.find((message) => !/超时|接口|部署|日志|模型|代码|需求/.test(message.text) && message.text.trim().length <= 20)
      if (technical === undefined || casual === undefined) throw new Error('Live group did not contain suitable classification samples')

      const decisions = await page.evaluate(async (payload) => {
        const classify = window.barnTest?.classifyConnectorEvents
        if (classify === undefined) throw new Error('Semantic test bridge is unavailable')
        return classify(payload)
      }, {
        query: '涉及代码、接口、缺陷、部署、日志、模型或技术实现的问题',
        instruction: 'Only surface code-related messages or messages that mention me.',
        events: [technical, casual],
      })

      const technicalDecision = decisions.find((decision) => decision.id === technical.id)
      const casualDecision = decisions.find((decision) => decision.id === casual.id)
      expect(technicalDecision).toMatchObject({ matches: true })
      expect(technicalDecision?.confidence).toBeGreaterThanOrEqual(0.65)
      expect(casualDecision?.matches).toBe(false)
    } finally {
      await page.evaluate((sourceId) => window.barn.connectorSources.remove(sourceId), source.id)
    }
  } finally {
    if (browser === undefined) await app!.close()
    else await browser.close()
  }
})

function recordsFrom(value: unknown): Array<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null) return []
  if (Array.isArray(value)) return value.filter((entry): entry is Record<string, unknown> => (
    typeof entry === 'object' && entry !== null && !Array.isArray(entry)
  ))
  const record = value as Record<string, unknown>
  for (const key of ['messages', 'items', 'result']) {
    const nested = record[key]
    if (Array.isArray(nested)) return recordsFrom(nested)
    if (typeof nested === 'object' && nested !== null) {
      const found = recordsFrom(nested)
      if (found.length > 0) return found
    }
  }
  return []
}
