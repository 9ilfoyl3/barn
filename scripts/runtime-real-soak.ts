import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { _electron as electron, type Page } from '@playwright/test'
import { enterWorkspace } from '../tests/e2e/workspace'

interface RuntimeMetric {
  pid: number
  type: string
  cpu?: { percentCPUUsage?: number }
  memory?: { workingSetSize?: number }
}

interface TaskProbe {
  id: string
  title: string
  status: string
  sessionId?: string
  createdAt: string
  startedAt?: string
  finishedAt?: string
}

interface SoakReport {
  environment: {
    sourceUserData: string
    providerId: string
    modelId: string
    reasoningEffort?: string
    runtimeMode: string
    prewarm: number
    concurrency: number
  }
  conversation: {
    ok: boolean
    latencyMs: number
    requestStatus: string
    replyPreview: string
    error?: string
  }
  load: {
    ok: boolean
    total: number
    completed: number
    failed: number
    cancelled: number
    durationMs: number
    latencyP50Ms: number
    latencyP95Ms: number
    latencyMaxMs: number
    peakActiveRuntimes: number
    peakUtilityProcesses: number
    peakTotalWorkingSetMb: number
    peakUtilityWorkingSetMb: number
    peakCpuPercent: number
    tasks: Array<{
      index: number
      status: string
      latencyMs?: number
      sessionId?: string
      error?: string
    }>
  }
  affinity: {
    ok: boolean
    firstSessionId?: string
    secondSessionId?: string
    sameSession: boolean
  }
  errors: string[]
}

const sourceUserData = resolve(
  process.env.BARN_REAL_SOAK_SOURCE_USER_DATA
    ?? join(process.env.HOME ?? process.cwd(), 'Library', 'Application Support', 'barn-desktop'),
)
const concurrency = positiveInteger(process.env.BARN_REAL_SOAK_CONCURRENCY, 6)
const timeoutMs = positiveInteger(process.env.BARN_REAL_SOAK_TIMEOUT_MS, 180_000)
const prewarm = Math.floor(positiveInteger(process.env.BARN_TASK_RUNTIME_PREWARM, 1))
const runtimeMode = 'per-session'
const keepProfile = process.env.BARN_REAL_SOAK_KEEP_PROFILE === '1'

const report: SoakReport = {
  environment: {
    sourceUserData,
    providerId: 'unknown',
    modelId: 'unknown',
    runtimeMode,
    prewarm,
    concurrency,
  },
  conversation: {
    ok: false,
    latencyMs: 0,
    requestStatus: 'not_started',
    replyPreview: '',
  },
  load: {
    ok: false,
    total: concurrency,
    completed: 0,
    failed: 0,
    cancelled: 0,
    durationMs: 0,
    latencyP50Ms: 0,
    latencyP95Ms: 0,
    latencyMaxMs: 0,
    peakActiveRuntimes: 0,
    peakUtilityProcesses: 0,
    peakTotalWorkingSetMb: 0,
    peakUtilityWorkingSetMb: 0,
    peakCpuPercent: 0,
    tasks: [],
  },
  affinity: {
    ok: false,
    sameSession: false,
  },
  errors: [],
}

log('preparing temporary profile')
const sourceSettings = await readSourceModelSettings()
report.environment.providerId = sourceSettings.providerId
report.environment.modelId = sourceSettings.modelId
if (sourceSettings.reasoningEffort !== undefined) report.environment.reasoningEffort = sourceSettings.reasoningEffort
const apiKey = await decryptApiKey(sourceSettings.providerId)
const temporaryUserData = await mkdtemp(join(tmpdir(), 'barn-real-soak-'))
await prepareProfile(temporaryUserData)
log('temporary profile ready', temporaryUserData)

const inheritedEnv = Object.fromEntries(
  Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
)
log('launching Barn')
const app = await electron.launch({
  args: ['.'],
  env: {
    ...inheritedEnv,
    ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
    BARN_USER_DATA_DIR: temporaryUserData,
    BARN_UI_LANGUAGE: 'zh-CN',
    BARN_E2E: '1',
    BARN_TASK_RUNTIME_PREWARM: String(prewarm),
    BARN_TASK_SESSION_IDLE_MS: '600000',
  },
})
log('Barn launched')
const electronProcess = app.process()
electronProcess.stdout?.on('data', (chunk) => log('electron stdout', chunk.toString().trim()))
electronProcess.stderr?.on('data', (chunk) => log('electron stderr', chunk.toString().trim()))

try {
  await sleep(1_000)
  log('window check', await app.evaluate(({ BrowserWindow }) => ({
    windows: BrowserWindow.getAllWindows().length,
    userData: process.env.BARN_USER_DATA_DIR,
  })))
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await enterWorkspace(page)
  log('workspace entered')

  const model = await page.evaluate(async () => {
    const snapshot = await window.barn.models.getSnapshot()
    const defaultModel = snapshot.defaultModel
    const provider = snapshot.providers.find((entry) => entry.id === defaultModel?.providerId)
    return {
      providerId: defaultModel?.providerId ?? 'missing',
      modelId: defaultModel?.modelId ?? 'missing',
      reasoningEffort: snapshot.defaultReasoningEffort,
      configured: provider?.configured ?? false,
      authSource: provider?.authSource,
    }
  })
  report.environment.providerId = model.providerId
  report.environment.modelId = model.modelId
  if (model.reasoningEffort !== undefined) report.environment.reasoningEffort = model.reasoningEffort
  await page.evaluate(async ({ providerId, key }) => {
    await window.barn.models.saveCredential({ providerId, apiKey: key })
  }, { providerId: model.providerId, key: apiKey })
  const configuredAfterImport = await page.evaluate(async () => {
    const snapshot = await window.barn.models.getSnapshot()
    return snapshot.providers.find((entry) => entry.id === snapshot.defaultModel?.providerId)?.configured ?? false
  })
  if (!configuredAfterImport || model.providerId === 'missing' || model.modelId === 'missing') {
    throw new Error(`Real model is not configured after profile copy (provider=${model.providerId}, auth=${model.authSource ?? 'unknown'})`)
  }
  log('real model ready', `${model.providerId}/${model.modelId}`)

  const conversationStarted = Date.now()
  log('submitting real Router conversation')
  const submitted = await page.evaluate(() => window.barn.router.submit({
    text: '请只回复 REAL_CONVERSATION_OK，不要调用任何工具，也不要解释。',
    locale: 'zh-CN',
  }))
  const conversationDeadline = Date.now() + timeoutMs
  let requestStatus = submitted.request.status
  let replyContent = ''
  while (Date.now() < conversationDeadline) {
    const snapshot = await page.evaluate(async (requestId) => {
      const [router, thread] = await Promise.all([
        window.barn.router.getSnapshot(),
        window.barn.threads.getSnapshot(),
      ])
      return {
        request: router.requests.find((request) => request.id === requestId),
        messages: thread.messages,
      }
    }, submitted.request.id)
    requestStatus = snapshot.request?.status ?? requestStatus
    replyContent = latestAssistantReply(snapshot.messages, submitted.userMessage.id)
    if (requestStatus === 'failed') {
      report.conversation.error = sanitize(snapshot.request?.error ?? 'Router request failed')
    }
    if (requestStatus === 'completed' && replyContent.length > 0) break
    if (requestStatus === 'failed' || requestStatus === 'cancelled') break
    await sleep(250)
  }
  report.conversation = {
    ok: requestStatus === 'completed' && replyContent.length > 0,
    latencyMs: Date.now() - conversationStarted,
    requestStatus,
    replyPreview: sanitize(replyContent).slice(0, 240),
    ...(report.conversation.error === undefined ? {} : { error: report.conversation.error }),
  }
  if (!report.conversation.ok) throw new Error(`Real Router conversation failed: ${requestStatus}`)
  log('real Router conversation completed', `${report.conversation.latencyMs}ms`)

  const peak = {
    activeRuntimes: 0,
    utilityProcesses: 0,
    totalWorkingSetMb: 0,
    utilityWorkingSetMb: 0,
    cpuPercent: 0,
  }
  let sampling = true
  const sampler = (async () => {
    while (true) {
      if (!sampling) break
      try {
        const [metrics, diagnostics] = await Promise.all([
          app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics() as unknown as RuntimeMetric[]),
          page.evaluate(async () => window.barn.diagnostics.get()),
        ])
        const utility = metrics.filter((metric) => metric.type === 'Utility')
        const totalWorkingSetKb = metrics.reduce((sum, metric) => sum + (metric.memory?.workingSetSize ?? 0), 0)
        const utilityWorkingSetKb = utility.reduce((sum, metric) => sum + (metric.memory?.workingSetSize ?? 0), 0)
        const cpuPercent = metrics.reduce((sum, metric) => sum + (metric.cpu?.percentCPUUsage ?? 0), 0)
        peak.activeRuntimes = Math.max(peak.activeRuntimes, diagnostics.sessionRuntimeDetails.length)
        peak.utilityProcesses = Math.max(peak.utilityProcesses, utility.length)
        peak.totalWorkingSetMb = Math.max(peak.totalWorkingSetMb, Math.round(totalWorkingSetKb / 1024))
        peak.utilityWorkingSetMb = Math.max(peak.utilityWorkingSetMb, Math.round(utilityWorkingSetKb / 1024))
        peak.cpuPercent = Math.max(peak.cpuPercent, Math.round(cpuPercent * 10) / 10)
      } catch {
        // Sampling is diagnostic only; task outcomes remain authoritative.
      }
      await sleep(250)
    }
  })()

  const loadStarted = Date.now()
  log('creating load Tasks', concurrency)
  const createdTasks = await page.evaluate(async (count) => {
    return Promise.all(Array.from({ length: count }, async (_, index) => {
      return window.barn.tasks.create({
        title: `真实运行时压测 ${index + 1}`,
        origin: 'user',
        prompt: `这是运行时压测任务 ${index + 1}。请只回复 RUNTIME_LOAD_${index + 1}，不要调用任何工具，不要解释。`,
      })
    }))
  }, concurrency)
  const taskIds = createdTasks.map((task) => task.id)
  const deadline = loadStarted + timeoutMs
  let probes: TaskProbe[] = []
  while (Date.now() < deadline) {
    probes = await page.evaluate(async (ids) => Promise.all(ids.map((id) => window.barn.tasks.get(id))), taskIds) as TaskProbe[]
    if (probes.every((task) => isTerminal(task.status))) break
    await sleep(250)
  }
  log('load wave reached terminal or timeout')
  sampling = false
  await sampler

  const terminal = probes.every((task) => isTerminal(task.status))
  const durations = probes
    .filter((task) => task.status === 'completed')
    .map((task) => Date.parse(task.finishedAt ?? new Date().toISOString()) - Date.parse(task.createdAt))
    .filter((duration) => Number.isFinite(duration) && duration >= 0)
    .toSorted((left, right) => left - right)
  const completed = probes.filter((task) => task.status === 'completed').length
  const failed = probes.filter((task) => task.status === 'failed').length
  const cancelled = probes.filter((task) => task.status === 'cancelled').length
  report.load = {
    ok: terminal && completed === concurrency,
    total: concurrency,
    completed,
    failed,
    cancelled,
    durationMs: Date.now() - loadStarted,
    latencyP50Ms: percentile(durations, 0.5),
    latencyP95Ms: percentile(durations, 0.95),
    latencyMaxMs: durations.at(-1) ?? 0,
    peakActiveRuntimes: peak.activeRuntimes,
    peakUtilityProcesses: peak.utilityProcesses,
    peakTotalWorkingSetMb: peak.totalWorkingSetMb,
    peakUtilityWorkingSetMb: peak.utilityWorkingSetMb,
    peakCpuPercent: peak.cpuPercent,
    tasks: probes.map((task, index) => ({
      index: index + 1,
      status: task.status,
      ...(isTerminal(task.status) && task.finishedAt !== undefined
        ? { latencyMs: Date.parse(task.finishedAt) - Date.parse(task.createdAt) }
        : {}),
      ...(task.sessionId === undefined ? {} : { sessionId: task.sessionId }),
      ...(task.status === 'failed' ? { error: 'Task failed' } : {}),
    })),
  }
  if (!report.load.ok) report.errors.push(`Load wave ended with ${completed}/${concurrency} completed`)
  log('load result', `${completed}/${concurrency} completed in ${report.load.durationMs}ms`)

  log('creating affinity pair')
  const firstAffinity = await page.evaluate(() => window.barn.tasks.create({
    title: '真实 affinity 任务 A',
    origin: 'user',
    affinityKey: `real-soak-${Date.now()}`,
    prompt: '请只回复 AFFINITY_A，不要调用任何工具。',
  }))
  const affinityFirst = await waitForTask(page, firstAffinity.id, deadline)
  const secondAffinity = await page.evaluate(async ({ affinityKey, taskId }) => window.barn.tasks.create({
    title: '真实 affinity 任务 B',
    origin: 'user',
    affinityKey,
    continuedFromTaskId: taskId,
    prompt: '请只回复 AFFINITY_B，不要调用任何工具。',
  }), { affinityKey: firstAffinity.affinityKey!, taskId: firstAffinity.id })
  const affinitySecond = await waitForTask(page, secondAffinity.id, deadline)
  report.affinity = {
    ok: affinityFirst.status === 'completed' && affinitySecond.status === 'completed' && affinityFirst.sessionId === affinitySecond.sessionId,
    ...(affinityFirst.sessionId === undefined ? {} : { firstSessionId: affinityFirst.sessionId }),
    ...(affinitySecond.sessionId === undefined ? {} : { secondSessionId: affinitySecond.sessionId }),
    sameSession: affinityFirst.sessionId !== undefined && affinityFirst.sessionId === affinitySecond.sessionId,
  }
  if (!report.affinity.ok) report.errors.push('Affinity Tasks did not complete in one shared Session')
  log('affinity result', report.affinity.ok ? 'shared Session confirmed' : 'failed')
} catch (error) {
  report.errors.push(sanitize(error instanceof Error ? error.message : String(error)))
} finally {
  log('closing Barn')
  await Promise.race([
    app.close().catch(() => undefined),
    sleep(10_000),
  ])
  if (!keepProfile) await rm(temporaryUserData, { recursive: true, force: true })
  log('cleanup complete')
}

const outputDirectory = join(process.cwd(), 'test-results')
await mkdir(outputDirectory, { recursive: true })
const outputPath = join(outputDirectory, `runtime-real-soak-${new Date().toISOString().replaceAll(':', '-')}.json`)
await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`)
console.log(JSON.stringify({ reportPath: outputPath, report }, null, 2))
if (report.errors.length > 0) process.exitCode = 1

async function prepareProfile(target: string): Promise<void> {
  const modelDirectory = join(target, 'models')
  await mkdir(modelDirectory, { recursive: true })
  await cp(join(sourceUserData, 'models', 'model-settings.json'), join(modelDirectory, 'model-settings.json'))
}

async function readSourceModelSettings(): Promise<{
  providerId: string
  modelId: string
  reasoningEffort?: string
}> {
  const raw = await readFile(join(sourceUserData, 'models', 'model-settings.json'), 'utf8')
  const parsed = JSON.parse(raw) as {
    defaultModel?: { providerId?: string; modelId?: string }
    defaultReasoningEffort?: string
  }
  if (parsed.defaultModel?.providerId === undefined || parsed.defaultModel.modelId === undefined) {
    throw new Error('Current Barn profile has no default model')
  }
  return {
    providerId: parsed.defaultModel.providerId,
    modelId: parsed.defaultModel.modelId,
    ...(parsed.defaultReasoningEffort === undefined ? {} : { reasoningEffort: parsed.defaultReasoningEffort }),
  }
}

async function decryptApiKey(providerId: string): Promise<string> {
  const helperPath = join(tmpdir(), `barn-safe-storage-read-${process.pid}-${Date.now()}.cjs`)
  await writeFile(helperPath, `
const { app, safeStorage } = require('electron')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const [userData, providerId] = process.argv.slice(2)
app.setName('barn-desktop')
app.setPath('userData', userData)
app.whenReady().then(async () => {
  const encrypted = readFileSync(join(userData, 'models', 'credentials.bin'), 'utf8')
  const decrypted = await safeStorage.decryptStringAsync(Buffer.from(encrypted, 'base64'))
  const parsed = JSON.parse(decrypted.result)
  const credential = parsed.credentials?.[providerId]
  if (credential?.type !== 'api_key' || typeof credential.key !== 'string') {
    throw new Error('Current provider does not use an API key credential')
  }
  process.stdout.write(JSON.stringify({ key: credential.key }), () => app.exit(0))
}).catch((error) => {
  process.stderr.write(String(error?.stack ?? error))
  app.exit(1)
})
`, { mode: 0o600 })
  try {
    const electronBinary = resolve('node_modules', '.bin', 'electron')
    const { stdout } = await promisify(execFile)(electronBinary, [helperPath, sourceUserData, providerId], {
      cwd: process.cwd(),
      env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true' },
      maxBuffer: 1024 * 1024,
    })
    const parsed = JSON.parse(stdout) as { key?: string }
    if (typeof parsed.key !== 'string' || parsed.key.length === 0) throw new Error('Failed to read the current API key')
    return parsed.key
  } finally {
    await rm(helperPath, { force: true })
  }
}

async function waitForTask(page: Page, taskId: string, deadline: number): Promise<TaskProbe> {
  let task: TaskProbe = await page.evaluate((id) => window.barn.tasks.get(id), taskId) as TaskProbe
  while (!isTerminal(task.status) && Date.now() < deadline) {
    await sleep(250)
    task = await page.evaluate((id) => window.barn.tasks.get(id), taskId) as TaskProbe
  }
  return task
}

function latestAssistantReply(messages: Array<{ id: string; role: string; content: unknown }>, userMessageId: string): string {
  const userIndex = messages.findIndex((message) => message.id === userMessageId)
  const candidates = userIndex >= 0 ? messages.slice(userIndex + 1) : messages
  const content = candidates.toReversed().find((message) => message.role === 'assistant')?.content
  return typeof content === 'string' ? content : ''
}

function isTerminal(status: string): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled'
}

function percentile(values: number[], fraction: number): number {
  if (values.length === 0) return 0
  const index = Math.min(values.length - 1, Math.max(0, Math.ceil(values.length * fraction) - 1))
  return values[index] ?? 0
}

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback
}

function log(message: string, detail?: unknown): void {
  const suffix = detail === undefined ? '' : ` ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`
  console.error(`[real-soak ${new Date().toISOString()}] ${message}${suffix}`)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
}

function sanitize(value: string): string {
  return value
    .replace(/Bearer\s+[A-Za-z0-9._-]+/giu, 'Bearer [redacted]')
    .replace(/sk-[A-Za-z0-9._-]+/gu, 'sk-[redacted]')
    .slice(0, 1_000)
}
