import { mkdir } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, nativeImage, nativeTheme, net, powerMonitor, shell, type IpcMainInvokeEvent } from 'electron'
import { registerModelIpc } from './ipc'
import { ModelService } from './models/model-service'
import { registerRuntimeIpc } from './platform/runtime-ipc'
import { ShellService } from './sandbox/shell-service'
import { loadOrCreateDeviceDataKey } from './session/device-data-key'
import { AesGcmEventCipher } from './session/event-cipher'
import { registerSessionIpc } from './session/session-ipc'
import { ThreadService } from './threads/thread-service'
import { registerThreadIpc } from './threads/thread-ipc'
import { registerDelegationIpc } from './delegation/delegation-ipc'
import { ActionService } from './actions/action-service'
import { registerDiagnosticsIpc } from './diagnostics/diagnostics-ipc'
import { DiagnosticsService } from './diagnostics/diagnostics-service'
import { MemoryService } from './memory/memory-service'
import { MemoryExtractionService } from './memory/memory-extraction'
import { registerMemoryIpc } from './memory/memory-ipc'
import { registerPermissionIpc } from './permissions/permission-ipc'
import { registerLocalSourceIpc } from './sources/local-source-ipc'
import { LocalSourceService } from './sources/local-source-service'
import { ConnectorSourceService } from './sources/connector-source-service'
import { registerConnectorSourceIpc } from './sources/connector-source-ipc'
import { ModelConnectorSemanticClassifier, type ConnectorSemanticClassifier } from './sources/connector-semantic-classifier'
import { PermissionService } from './permissions/permission-service'
import { TaskConversationService } from './tasks/task-conversation-service'
import { ModelTaskRouterDecisionEngine } from './tasks/task-router-coordinator'
import { registerTaskIpc } from './tasks/task-ipc'
import { registerRoutineIpc } from './tasks/routine-ipc'
import { registerRouterIpc } from './router/router-ipc'
import { RouterService } from './router/router-service'
import { ModelRouterDecisionEngine } from './router/router-decision'
import { TaskKeeper } from './tasks/task-keeper'
import { TaskGuardService } from './tasks/task-guard'
import { TaskService } from './tasks/task-service'
import { TaskActionCoordinator } from './tasks/task-action-coordinator'
import { SessionStore } from './session/session-store'
import { scrubbedShellEnvironment } from './sandbox/environment'
import { ToolService } from './tools/tool-service'
import { ToolCoordinator, toolServiceBackend } from './tools/tool-coordinator'
import { AgentService } from './worker/agent-service'
import { createElectronWorkerTransport } from './worker/electron-worker-transport'
import { WorkerSupervisor } from './worker/worker-supervisor'
import { SessionRuntimeManager } from './worker/session-runtime-manager'
import { nativeLocale } from './platform/native-locale'
import { getRuntimeCapabilities } from './platform/runtime-capabilities'
import { AlwaysOnLifecycle } from './lifecycle/always-on-lifecycle'
import { BrowserService } from './browser/browser-service'
import { registerBrowserIpc } from './browser/browser-ipc'
import { BrowserToolService, type BrowserToolContext } from './browser/browser-tools'
import { DEFAULT_ACCESS_MODE, resolveUserFileRoots } from './access/access-mode'
import { RipgrepSearch } from './search/ripgrep'
import { BrowserSessionStore } from './browser/browser-session-store'
import { TerminalService } from './terminal/terminal-service'
import { ConnectorService } from './connectors/connector-service'
import { ConnectorCredentialStore } from './connectors/connector-credentials'
import { builtinConnectorDefinitions } from './connectors/catalog'
import { EmailConnectorAdapter } from './connectors/email-adapter'
import { DingTalkConnectorAdapter } from './connectors/dingtalk-adapter'
import { DingTalkRuntime } from './connectors/dingtalk-runtime'
import { GithubConnectorAdapter } from './connectors/github-adapter'
import { registerConnectorIpc } from './connectors/connector-ipc'
import { registerDingTalkIpc } from './connectors/dingtalk-ipc'
import { ElectronSecretCodec } from './models/electron-secret-codec'
import { registerTerminalIpc } from './terminal/terminal-ipc'
import { SkillService } from './skills/skill-service'
import { registerSkillIpc } from './skills/skill-ipc'
import { createOfficeCliExecutor } from './office/officecli-executor'
import { resolveOfficeCliBinary } from './office/officecli-path'
import { OfficeFileService } from './office/office-file-service'
import { OfficeCliService } from './office/officecli-service'
import { OfficeRenderer } from './office/office-renderer'
import { registerArtifactIpc } from './artifacts/artifact-ipc'
import { registerWorkspaceIpc } from './tools/workspace-ipc'
import { WorkspaceUndoStore } from './tools/workspace-undo-store'
import { LocalSkillScanner, parseSkillRootList } from './skills/local-skill-scanner'

if (process.env.BARN_USER_DATA_DIR !== undefined) {
  app.setPath('userData', process.env.BARN_USER_DATA_DIR)
}

const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) app.quit()

let mainWindow: BrowserWindow | undefined
let modelService: ModelService | undefined
let sessionStore: SessionStore | undefined
let agentService: AgentService | undefined
let taskService: TaskService | undefined
let taskConversationService: TaskConversationService | undefined
let taskKeeper: TaskKeeper | undefined
let taskGuardService: TaskGuardService | undefined
let routerService: RouterService | undefined
let permissionService: PermissionService | undefined
let actionService: ActionService | undefined
let taskActionCoordinator: TaskActionCoordinator | undefined
let localSourceService: LocalSourceService | undefined
let connectorSourceService: ConnectorSourceService | undefined
let lifecycle: AlwaysOnLifecycle | undefined
let diagnosticsService: DiagnosticsService | undefined
let memoryExtractionService: MemoryExtractionService | undefined
let browserService: BrowserService | undefined
const taskBrowserServices = new Map<string, BrowserService>()
let terminalService: TerminalService | undefined
let connectorService: ConnectorService | undefined
let skillService: SkillService | undefined
let maintenanceTimer: NodeJS.Timeout | undefined
let isQuitting = false
let shutdownStarted = false
let shutdownComplete = false
const shellService = new ShellService()

function windowBackgroundColor(): string {
  return nativeTheme.shouldUseDarkColors ? '#181817' : '#fbfbfa'
}

function appIconPath(): string {
  const fileName = process.platform === 'win32' ? 'appIcon.ico' : 'appIcon.png'
  return join(app.getAppPath(), 'resources', fileName)
}

function loadAppIcon() {
  return nativeImage.createFromPath(join(app.getAppPath(), 'resources', 'appIcon.png'))
}

async function createWindow(): Promise<void> {
  if (mainWindow !== undefined && !mainWindow.isDestroyed()) {
    mainWindow.show()
    mainWindow.focus()
    return
  }
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 980,
    minHeight: 680,
    show: false,
    ...(process.platform === 'darwin'
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 14, y: 19 },
        }
      : {}),
    backgroundColor: windowBackgroundColor(),
    icon: appIconPath(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  })

  mainWindow = window
  browserService = new BrowserService(
    window,
    new BrowserSessionStore(join(app.getPath('userData'), 'browser-session.json')),
  )
  window.once('ready-to-show', () => window.show())
  window.on('close', (event) => {
    if (isQuitting) return
    event.preventDefault()
    window.hide()
  })
  window.on('closed', () => {
    browserService?.dispose()
    browserService = undefined
    for (const browser of taskBrowserServices.values()) browser.dispose()
    taskBrowserServices.clear()
    if (mainWindow === window) mainWindow = undefined
  })

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })

  window.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env.ELECTRON_RENDERER_URL
    const allowed = devUrl !== undefined && url.startsWith(devUrl)
    if (!allowed) event.preventDefault()
  })

  if (process.env.ELECTRON_RENDERER_URL !== undefined) {
    await window.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    await window.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function showWindow(): void {
  if (mainWindow === undefined || mainWindow.isDestroyed()) void createWindow()
  else {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  }
}

function showTasks(): void {
  showWindow()
  const send = (): void => mainWindow?.webContents.send('runtime:show-tasks')
  if (mainWindow?.webContents.isLoading()) mainWindow.webContents.once('did-finish-load', send)
  else send()
}

function resumeWork(): void {
  taskKeeper?.kick()
  void memoryExtractionService?.runOnce().catch(() => undefined)
  void localSourceService?.pollNow()
  void connectorSourceService?.pollNow().catch(() => undefined)
  void actionService?.runDue()
}

function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url ?? ''
  const devUrl = process.env.ELECTRON_RENDERER_URL
  return url.startsWith('file://')
    || (devUrl !== undefined && url.startsWith(devUrl))
}

function getTaskBrowser(context: BrowserToolContext): BrowserService | undefined {
  if (mainWindow === undefined || mainWindow.isDestroyed()) return undefined
  const key = context.sessionId ?? 'unscoped'
  const existing = taskBrowserServices.get(key)
  if (existing !== undefined) return existing
  const browser = new BrowserService(mainWindow, undefined, {
    partition: `barn-task-browser:${key}`,
    publishEvents: false,
  })
  taskBrowserServices.set(key, browser)
  return browser
}

void app.whenReady().then(async () => {
  const appIcon = loadAppIcon()
  if (process.platform === 'darwin') {
    app.dock?.setIcon(appIcon)
    app.setAboutPanelOptions({
      applicationName: 'Barn',
      applicationVersion: app.getVersion(),
      iconPath: join(app.getAppPath(), 'resources', 'appIcon.png'),
    })
  }
  nativeTheme.on('updated', () => mainWindow?.setBackgroundColor(windowBackgroundColor()))
  const userData = app.getPath('userData')
  modelService = new ModelService(app.getPath('userData'))
  await modelService.initialize()
  const deviceKey = await loadOrCreateDeviceDataKey(join(userData, 'sessions', 'device-key.bin'))
  const deviceCipher = new AesGcmEventCipher(deviceKey)
  sessionStore = new SessionStore(
    join(userData, 'sessions', 'sessions.db'),
    deviceCipher,
  )
  await sessionStore.initialize()
  sessionStore.recoverInterruptedSessions()
  sessionStore.taskRuns.recoverInterruptedRuns()
  sessionStore.tasks.recoverInterruptedTasks()
  const workspaceRoot = join(userData, 'workspace')
  const outputRoot = join(userData, 'output')
  const privateTempRoot = join(userData, 'sandbox-temp')
  await Promise.all([
    mkdir(workspaceRoot, { recursive: true, mode: 0o700 }),
    mkdir(outputRoot, { recursive: true, mode: 0o700 }),
    mkdir(privateTempRoot, { recursive: true, mode: 0o700 }),
  ])
  const memoryService = new MemoryService(sessionStore.memories)
  const scanInterval = Number(process.env.BARN_SKILL_SCAN_INTERVAL_MS)
  const skillScanner = new LocalSkillScanner({
    ...(process.env.BARN_SKILL_HOME_DIR === undefined ? {} : { homeDirectory: process.env.BARN_SKILL_HOME_DIR }),
    workspaceRoot,
    extraRoots: parseSkillRootList(process.env.BARN_SKILL_ROOTS, delimiter),
    includeDefaultRoots: process.env.BARN_SKIP_DEFAULT_SKILL_ROOTS !== '1',
    includePluginRoots: process.env.BARN_DISABLE_PLUGIN_SKILLS !== '1',
    ...(Number.isFinite(scanInterval) && scanInterval > 0 ? { pollIntervalMs: scanInterval } : {}),
  })
  skillService = new SkillService(sessionStore.skills, skillScanner)
  await skillService.initialize()
  skillService.start()
  const dingTalkRuntime = new DingTalkRuntime(join(userData, 'connectors'), {
    fetch: (input, init) => net.fetch(input instanceof URL ? input.toString() : input, init),
  })
  connectorService = new ConnectorService(
    sessionStore.connectors,
    new ConnectorCredentialStore(join(userData, 'connectors', 'credentials.enc'), new ElectronSecretCodec()),
    () => actionService,
    () => permissionService,
    {
      definitions: builtinConnectorDefinitions(),
      onChanged: () => connectorSourceService?.kick(),
      adapters: [
        new EmailConnectorAdapter(),
        new GithubConnectorAdapter(),
        new DingTalkConnectorAdapter(dingTalkRuntime),
      ],
    },
  )
  await connectorService.removeUnsupportedKinds(['wecomMail'])
  await clearDingTalkLegacyCredentials(connectorService)
  const threadService = new ThreadService(sessionStore.threads)
  terminalService = new TerminalService(outputRoot, privateTempRoot)
  const accessRoots = resolveUserFileRoots()
  const officeFileService = new OfficeFileService()
  const officeCliService = new OfficeCliService(
    createOfficeCliExecutor({
      binaryPath: resolveOfficeCliBinary(),
      privateTempRoot,
      environment: scrubbedShellEnvironment(process.env, privateTempRoot),
    }),
    officeFileService,
    privateTempRoot,
  )
  const officeRenderer = new OfficeRenderer(officeCliService, privateTempRoot)
  const searchBackend = new RipgrepSearch({
    privateTempRoot,
    workspaceRoot,
    bundledRoot: app.isPackaged
      ? join(process.resourcesPath, 'rg')
      : join(app.getAppPath(), 'resources', 'rg'),
    allowPathFallback: !app.isPackaged,
  })
  const workspaceUndo = new WorkspaceUndoStore()
  const browserTools = new BrowserToolService({
    getBrowser: getTaskBrowser,
    workspaceRoot,
    outputRoot,
    privateTempRoot,
    getAccessRoots: () => accessRoots,
    getPermissions: () => permissionService,
  })
  const tools = new ToolService({
    workspaceRoot,
    outputRoot,
    privateTempRoot,
    accessRoots,
    getAccessMode: () => permissionService?.getAccessMode() ?? DEFAULT_ACCESS_MODE,
    getPermissions: () => permissionService,
    search: searchBackend,
    shell: shellService,
    office: { cli: officeCliService, renderer: officeRenderer },
    memory: memoryService,
    browser: browserTools,
    connectors: connectorService,
    watches: () => connectorSourceService,
    skills: skillService,
    sessions: sessionStore,
    workspaceUndo,
  })
  const toolCoordinator = new ToolCoordinator([
    toolServiceBackend('browser', (name) => name.startsWith('browser_'), tools),
    toolServiceBackend('office', (name) => name.startsWith('office_'), tools),
    toolServiceBackend('shell', (name) => name === 'shell', tools),
    toolServiceBackend('connector', (name) => name.startsWith('connector_') || name.startsWith('watch_'), tools),
    toolServiceBackend('workspace', () => true, tools),
  ])
  const createSupervisor = (runtimeId: string): WorkerSupervisor => new WorkerSupervisor({
    createTransport: () => createElectronWorkerTransport(
      join(__dirname, 'worker.js'),
      scrubbedShellEnvironment(process.env, privateTempRoot),
      runtimeId,
    ),
    autoRestart: false,
  })
  const runtimeController = new SessionRuntimeManager({
    createSupervisor,
    ...(positiveNumber(process.env.BARN_TASK_SESSION_IDLE_MS) === undefined
      ? {}
      : { idleMs: positiveNumber(process.env.BARN_TASK_SESSION_IDLE_MS)! }),
  })
  const prewarmCount = process.env.BARN_TASK_RUNTIME_PREWARM === '0'
    ? 0
    : Math.floor(positiveNumber(process.env.BARN_TASK_RUNTIME_PREWARM) ?? 1)
  await runtimeController.prewarm?.(prewarmCount)
  agentService = new AgentService(runtimeController, modelService, sessionStore, toolCoordinator, memoryService, threadService, skillService)
  await agentService.start()
  if (process.env.BARN_E2E === '1') {
    const testBridge = globalThis as typeof globalThis & {
      barnTestKillRuntime?: (runtimeId: string) => Promise<boolean>
      barnTestRuntimeSnapshot?: () => ReturnType<SessionRuntimeManager['snapshot']>
      barnTestClassifyConnectorEvents?: ConnectorSemanticClassifier['classify']
    }
    testBridge.barnTestKillRuntime = async (runtimeId: string) => {
      const runtime = runtimeController.snapshot().find((entry) => entry.runtimeId === runtimeId)
      if (runtime === undefined) return false
      await runtimeController.killSession(runtime.sessionId)
      return true
    }
    testBridge.barnTestRuntimeSnapshot = () => runtimeController.snapshot()
  }
  taskService = new TaskService(sessionStore.tasks)
  permissionService = new PermissionService(sessionStore.permissions, taskService)
  actionService = new ActionService(sessionStore.actions, permissionService)
  taskActionCoordinator = new TaskActionCoordinator(taskService, actionService)
  taskConversationService = new TaskConversationService(
    taskService,
    sessionStore,
    new ModelTaskRouterDecisionEngine(modelService, memoryService),
  )
  routerService = new RouterService(
    sessionStore.router,
    threadService,
    sessionStore,
    taskService,
    new ModelRouterDecisionEngine(modelService, memoryService, {
      listTools: () => tools.listRouterTools(),
      execute: (toolName, args, context) => tools.execute(toolName, args, {
        ...(context.workingDirectory === undefined ? {} : { workingDirectory: context.workingDirectory }),
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      }),
    }),
    {
      getConnectorContext: async () => (await connectorService!.list()).map((connector) => ({
        id: connector.id,
        kind: connector.kind,
        name: connector.name,
        status: connector.status,
        capabilities: connector.capabilities.map((capability) => capability.id),
      })),
      getPendingApprovals: () => permissionService?.listPending() ?? [],
    },
  )
  taskKeeper = new TaskKeeper(agentService, taskService, sessionStore, {
    resumeQueuedRoutineTasks: false,
    routerRequestIdForTask: (taskId) => routerService?.requestIdForTask(taskId),
    providerConcurrency: taskProviderConcurrency(),
    getProviderId: () => modelService?.getDefaultSelection()?.providerId,
    ...(positiveNumber(process.env.BARN_TASK_SESSION_IDLE_MS) === undefined
      ? {}
      : { sessionIdleMs: positiveNumber(process.env.BARN_TASK_SESSION_IDLE_MS)! }),
    taskEffectsForTask: (taskId) => actionService?.list()
      .filter((action) => action.taskId === taskId)
      .map((action) => ({
        id: action.id,
        status: action.status,
        ...(action.approvalId === undefined ? {} : { approvalId: action.approvalId }),
        ...(action.lastError === undefined ? {} : { lastError: action.lastError }),
      })) ?? [],
  }, threadService)
  taskKeeper.start()
  taskGuardService = new TaskGuardService(
    taskService,
    sessionStore.taskRuns,
    taskKeeper,
    {
      ...(positiveNumber(process.env.BARN_TASK_GUARD_INTERVAL_MS) === undefined ? {} : { intervalMs: positiveNumber(process.env.BARN_TASK_GUARD_INTERVAL_MS)! }),
      ...(positiveNumber(process.env.BARN_TASK_GUARD_SILENT_MS) === undefined ? {} : { silentMs: positiveNumber(process.env.BARN_TASK_GUARD_SILENT_MS)! }),
      ...(positiveNumber(process.env.BARN_TASK_GUARD_GRACE_MS) === undefined ? {} : { graceMs: positiveNumber(process.env.BARN_TASK_GUARD_GRACE_MS)! }),
    },
  )
  taskGuardService.start()
  routerService.start()
  connectorService.registerActionHandler(actionService)
  actionService.start()
  connectorService.reconcileDirectWriteApprovals()
  taskActionCoordinator.start()
  localSourceService = new LocalSourceService(sessionStore.localSources, taskService)
  localSourceService.start()
  const connectorSemanticClassifier = new ModelConnectorSemanticClassifier(modelService)
  connectorSourceService = new ConnectorSourceService(
    sessionStore.connectorSources,
    taskService,
    connectorService,
    {
      getAutomationSettings: () => localSourceService!.getAutomationSettings(),
      semanticClassifier: connectorSemanticClassifier,
    },
  )
  if (process.env.BARN_E2E === '1') {
    (globalThis as typeof globalThis & {
      barnTestClassifyConnectorEvents?: ConnectorSemanticClassifier['classify']
    }).barnTestClassifyConnectorEvents = (input, signal) => connectorSemanticClassifier.classify(input, signal)
    ipcMain.handle('test:classify-connector-events', (event, input) => {
      if (!isTrustedSender(event)) throw new Error('Untrusted IPC sender')
      return connectorSemanticClassifier.classify(input as Parameters<ConnectorSemanticClassifier['classify']>[0])
    })
  }
  connectorSourceService.start()
  registerModelIpc(modelService, isTrustedSender)
  registerMemoryIpc(memoryService, isTrustedSender)
  registerConnectorIpc(connectorService, isTrustedSender)
  registerDingTalkIpc(dingTalkRuntime, isTrustedSender)
  registerSkillIpc(skillService, isTrustedSender)
  registerSessionIpc(sessionStore, agentService, join(workspaceRoot, 'attachments'), isTrustedSender, () => nativeLocale())
  registerArtifactIpc(isTrustedSender, [workspaceRoot, outputRoot, privateTempRoot, ...accessRoots])
  registerWorkspaceIpc(workspaceUndo, isTrustedSender)
  registerThreadIpc(threadService, isTrustedSender)
  registerDelegationIpc(isTrustedSender)
  registerTaskIpc(taskService, taskConversationService, isTrustedSender)
  registerRoutineIpc(sessionStore.routines, isTrustedSender)
  registerRouterIpc(routerService, isTrustedSender)
  registerPermissionIpc(permissionService, isTrustedSender)
  registerLocalSourceIpc(localSourceService, isTrustedSender)
  registerConnectorSourceIpc(connectorSourceService, isTrustedSender)
  diagnosticsService = new DiagnosticsService(
    sessionStore,
    localSourceService,
    userData,
    () => getRuntimeCapabilities(shellService),
    () => browserService,
    () => agentService?.runtimeSnapshot() ?? [],
  )
  registerDiagnosticsIpc(diagnosticsService, isTrustedSender)
  memoryExtractionService = new MemoryExtractionService(sessionStore, modelService, {
    threads: threadService,
    isRouterIdle: () => {
      const snapshot = routerService?.getSnapshot()
      return snapshot !== undefined && snapshot.queuedCount === 0 && snapshot.activeRequest === undefined
    },
  })
  memoryExtractionService.start()
  sessionStore.runRetention()
  maintenanceTimer = setInterval(() => sessionStore?.runRetention(), 24 * 60 * 60 * 1_000)
  maintenanceTimer.unref()
  registerRuntimeIpc(shellService, isTrustedSender, () => nativeLocale())
  registerBrowserIpc(() => browserService, isTrustedSender)
  registerTerminalIpc(terminalService, isTrustedSender)
  await createWindow()
  lifecycle = new AlwaysOnLifecycle({
    showWindow,
    showTasks,
    resumeWork,
    quit: () => {
      isQuitting = true
      app.quit()
    },
  }, taskService)
  lifecycle.install()
  powerMonitor.on('resume', resumeWork)
  powerMonitor.on('unlock-screen', resumeWork)

  app.on('activate', showWindow)
}).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`Barn failed to start: ${message}`)
  dialog.showErrorBox('Barn could not start', message)
  app.quit()
})

function positiveNumber(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

function taskProviderConcurrency(): Record<string, number> {
  const value = process.env.BARN_TASK_PROVIDER_CONCURRENCY
  if (value === undefined || value.trim() === '') return {}
  const limits: Record<string, number> = {}
  for (const entry of value.split(',')) {
    const [providerId, rawLimit] = entry.trim().split(/[:=]/u, 2)
    const limit = positiveNumber(rawLimit)
    if (providerId !== undefined && providerId.trim() !== '' && limit !== undefined) {
      limits[providerId.trim()] = Math.max(1, Math.floor(limit))
    }
  }
  return limits
}

async function clearDingTalkLegacyCredentials(connectors: ConnectorService): Promise<void> {
  for (const connector of await connectors.list()) {
    if (connector.kind !== 'dingtalk') continue
    await connectors.saveCredentials({ connectorId: connector.id, values: {}, replace: true })
  }
}

// Barn stays resident for background Tasks. Quit is explicit from the tray or app menu.
app.on('window-all-closed', () => {})

app.on('before-quit', (event) => {
  isQuitting = true
  if (shutdownComplete) return
  event.preventDefault()
  if (shutdownStarted) return
  shutdownStarted = true
  const testBridge = globalThis as typeof globalThis & {
    barnTestKillRuntime?: (runtimeId: string) => Promise<boolean>
    barnTestRuntimeSnapshot?: () => ReturnType<SessionRuntimeManager['snapshot']>
  }
  delete testBridge.barnTestKillRuntime
  delete testBridge.barnTestRuntimeSnapshot
  lifecycle?.dispose()
  lifecycle = undefined
  taskGuardService?.stop()
  taskGuardService = undefined
  taskKeeper?.stop()
  taskKeeper = undefined
  routerService?.stop()
  routerService = undefined
  taskService = undefined
  permissionService = undefined
  taskActionCoordinator?.stop()
  taskActionCoordinator = undefined
  actionService?.stop()
  actionService = undefined
  connectorSourceService?.stop()
  connectorSourceService = undefined
  localSourceService?.stop()
  localSourceService = undefined
  skillService?.stop()
  skillService = undefined
  diagnosticsService = undefined
  connectorService = undefined
  memoryExtractionService?.stop()
  memoryExtractionService = undefined
  browserService?.dispose()
  browserService = undefined
  for (const browser of taskBrowserServices.values()) browser.dispose()
  taskBrowserServices.clear()
  terminalService?.disposeAll()
  terminalService = undefined
  if (maintenanceTimer !== undefined) clearInterval(maintenanceTimer)
  maintenanceTimer = undefined

  const agent = agentService
  agentService = undefined
  void (async () => {
    await settleWithin(agent?.stop(3_000) ?? Promise.resolve(), 5_000)
    sessionStore?.close()
    sessionStore = undefined
    shutdownComplete = true
    app.quit()
  })()
})

async function settleWithin(promise: Promise<unknown>, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  await Promise.race([
    promise.catch(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs)
      timer.unref()
    }),
  ])
  if (timer !== undefined) clearTimeout(timer)
}

app.on('second-instance', showWindow)
