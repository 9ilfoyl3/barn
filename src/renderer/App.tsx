import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import 'streamdown/styles.css'
import { Attachment01Icon } from '@hugeicons/core-free-icons'
import {
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  Folder,
  Globe2,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Sparkles,
  Home,
  ListTodo,
  Plug,
  Settings2,
  Paperclip,
} from 'lucide-react'
import {
  resolveReasoningEffort,
  type AccessMode,
  type ModelDescriptor,
  type ApprovalRequest,
  type AttachmentDescriptor,
  type BrowserState,
  type ModelConfigSnapshot,
  type SessionLiveEvent,
  type RouterRequest,
  type RoutineNotification,
  type RoutineNotificationCursor,
  type RoutineNotificationPage,
  type SessionSummary,
  type SkillSummary,
  type Task,
  type TaskLiveEvent,
  type TaskProgressSnapshot,
  type VisibleMessage,
} from '../shared/models'
import { attachmentDisplayName } from '../shared/attachments'
import { LanguagePicker } from './LanguagePicker'
import { completeHomeTour, createHomeTour, readPendingHomeTour } from './home-tour'
import { PluginsPage } from './PluginsPage'
import { SettingsPage, type SettingsSectionKey } from './SettingsPage'
import { AppToaster, useErrorToast } from './notifications'
import { formatRoutineQuote, mergeRoutineNotifications } from './routine-format'
import PromptBar from './components/PromptBar'
import { BrowserPanel, type BrowserQuickAction } from './BrowserPanel'
import { UtilityPanel, type UtilityTab, type UtilityTabType } from './UtilityPanel'
import { ConversationParts, PendingThinking } from './ConversationParts'
import { AssistantResult } from './AssistantResult'
import { ChangedFilesCard } from './ChangedFilesCard'
import { ConversationTaskCard } from './ConversationTaskCard'
import { ConversationTaskDock } from './ConversationTaskDock'
import { ConversationApprovalDock } from './ConversationApprovalDock'
import { taskElapsedLabel, taskProgressLabel, useProgressClock } from './task-progress'
import './composer-workspace.css'
import './browser-panel.css'
import { TaskCenter } from './TaskCenter'
import { TodayPanel } from './TodayPanel'
import { TaskRail } from './TaskRail'
import { TaskDetailPage } from './TaskDetailPage'
import { TaskApprovalCard } from './TaskApprovalCard'
import { ReplyGuideGroup } from './ReplyGuideGroup'
import { CommandPalette } from './CommandPalette'
import { BarnMark } from './icons/BarnMark'
import { isExecutingTask, resolveMessageActivity } from './message-activity'
import './secretary.css'
import './home-redesign.css'
import './agent-activity.css'
import './conversation-guide.css'
import './conversation-tasks.css'
import { initializeAppLanguage } from './i18n'
import { buildSkillCommands, commandForSkill } from './skill-commands'
import { TooltipButton } from './components/TooltipButton'
import { MessageBubble, MessageBubbleGroup } from '@/components/beui/components/agents/message-bubble'
import {
  applyLiveEvent,
  conversationRenderEntries,
  mergeThreadAndSessionMessages,
  type ChatMessage,
  messagesFromEvents,
  type ConversationPart,
} from './conversation'
import { Button } from './components/Button'
import Dock, { type DockItem } from './components/Dock'

type HomePane = 'routines' | 'tasks'
type AppView = 'conversation' | 'tasks' | 'task-detail' | 'plugins' | 'settings'

interface AppLocation {
  view: AppView
  selectedTaskId?: string
  settingsSection?: SettingsSectionKey
}

interface NavigationState {
  entries: AppLocation[]
  index: number
}

const DEFAULT_HOME_PANE_WIDTHS: Record<HomePane, number> = {
  routines: 320,
  tasks: 304,
}

const HOME_PANE_LIMITS: Record<HomePane, { min: number; max: number }> = {
  routines: { min: 248, max: 430 },
  tasks: { min: 272, max: 420 },
}

const DEFAULT_BROWSER_PANE_WIDTH = 680
const BROWSER_PANE_LIMITS = { min: 420, max: 860, minMain: 300 }

const DEFAULT_USER_NAME = 'Friend'
const ROUTINE_PAGE_SIZE = 20

function userInitial(name: string): string {
  const trimmed = name.trim()
  return (trimmed ? Array.from(trimmed)[0]! : 'B').toLocaleUpperCase()
}

const ACKNOWLEDGED_ROUTINES_STORAGE_KEY = 'barn.acknowledged-routines'
const SIDEBAR_COLLAPSED_STORAGE_KEY = 'barn.app-sidebar.collapsed'
const MAX_NAVIGATION_ENTRIES = 60

function readSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === 'true'
  } catch {
    return false
  }
}

function persistSidebarCollapsed(collapsed: boolean): void {
  try {
    window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(collapsed))
  } catch {
    // The current app session still reflects the user's choice.
  }
}

function appLocationsEqual(left: AppLocation, right: AppLocation): boolean {
  return left.view === right.view
    && left.selectedTaskId === right.selectedTaskId
    && left.settingsSection === right.settingsSection
}

function readAcknowledgedRoutineIds(): Set<string> {
  try {
    const raw = window.localStorage.getItem(ACKNOWLEDGED_ROUTINES_STORAGE_KEY)
    if (raw === null) return new Set()
    const parsed: unknown = JSON.parse(raw)
    return new Set(Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string').slice(-200) : [])
  } catch {
    return new Set()
  }
}

function persistAcknowledgedRoutineIds(ids: Set<string>): void {
  try {
    window.localStorage.setItem(ACKNOWLEDGED_ROUTINES_STORAGE_KEY, JSON.stringify([...ids].slice(-200)))
  } catch {
    // Acknowledgement remains effective for the current app session.
  }
}

function clampPaneWidth(side: HomePane, width: number): number {
  const limit = HOME_PANE_LIMITS[side]
  return Math.round(Math.min(limit.max, Math.max(limit.min, width)))
}

function clampBrowserPaneWidth(width: number, shellWidth: number): number {
  const availableWidth = shellWidth > 0 ? shellWidth : window.innerWidth
  const max = Math.max(
    BROWSER_PANE_LIMITS.min,
    Math.min(BROWSER_PANE_LIMITS.max, availableWidth - BROWSER_PANE_LIMITS.minMain),
  )
  return Math.round(Math.min(max, Math.max(BROWSER_PANE_LIMITS.min, width)))
}

const CONFIGURE_MODELS_KEY = '__configure_models__'

function composerModelKey(model: Pick<ModelDescriptor, 'providerId' | 'id'>): string {
  return `${model.providerId}::${model.id}`
}

type DockTheme = 'light' | 'dark'

function resolveDockTheme(): DockTheme {
  const root = document.documentElement
  const attribute = root.getAttribute('data-theme')
  if (attribute === 'light' || attribute === 'dark') return attribute
  if (root.classList.contains('dark')) return 'dark'
  if (root.classList.contains('light')) return 'light'
  return window.matchMedia?.('(prefers-color-scheme: dark)')?.matches ? 'dark' : 'light'
}

function useDockTheme(): DockTheme {
  const [theme, setTheme] = useState<DockTheme>(resolveDockTheme)

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const sync = (): void => setTheme(resolveDockTheme())
    media.addEventListener('change', sync)
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] })
    return () => {
      media.removeEventListener('change', sync)
      observer.disconnect()
    }
  }, [])

  return theme
}

interface AppProps {
  userName?: string
}

export function App({ userName = DEFAULT_USER_NAME }: AppProps) {
  const { t } = useTranslation()
  const [snapshot, setSnapshot] = useState<ModelConfigSnapshot>()
  const [settingsSection, setSettingsSection] = useState<SettingsSectionKey>()
  const [modelSelectionBusy, setModelSelectionBusy] = useState(false)
  const [accessMode, setAccessMode] = useState<AccessMode>('recommended')
  const [accessModeBusy, setAccessModeBusy] = useState(false)
  const [sessions, setSessions] = useState<SessionSummary[]>([])
  const [activeSessionId, setActiveSessionId] = useState<string>()
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [threadMessages, setThreadMessages] = useState<VisibleMessage[]>([])
  const [routerRequests, setRouterRequests] = useState<RouterRequest[]>([])
  const [input, setInput] = useState('')
  const [composerModels, setComposerModels] = useState<ModelDescriptor[]>([])
  const [availableSkills, setAvailableSkills] = useState<SkillSummary[]>([])
  const [attachments, setAttachments] = useState<AttachmentDescriptor[]>([])
  const [workingDirectory, setWorkingDirectory] = useState<string>()
  const [liveParts, setLiveParts] = useState<ConversationPart[]>([])
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const [accountOpen, setAccountOpen] = useState(false)
  const [commandOpen, setCommandOpen] = useState(false)
  const [view, setView] = useState<AppView>('conversation')
  const [selectedTaskId, setSelectedTaskId] = useState<string>()
  const [navigation, setNavigation] = useState<NavigationState>({
    entries: [{ view: 'conversation' }],
    index: 0,
  })
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readSidebarCollapsed)
  const [tasks, setTasks] = useState<Task[]>([])
  const [taskProgress, setTaskProgress] = useState<Record<string, TaskProgressSnapshot>>({})
  const [routineNotifications, setRoutineNotifications] = useState<RoutineNotification[]>([])
  const [routineTotal, setRoutineTotal] = useState(0)
  const [routineHasMore, setRoutineHasMore] = useState(false)
  const [routineLoadingMore, setRoutineLoadingMore] = useState(false)
  const routineCursorRef = useRef<RoutineNotificationCursor | undefined>(undefined)
  const routineKnownIdsRef = useRef(new Set<string>())
  const routineHasMoreRef = useRef(false)
  const routineLoadingRef = useRef(false)
  const routineTotalVersionRef = useRef(0)
  const [tasksLoading, setTasksLoading] = useState(true)
  const [taskError, setTaskError] = useState<string>()
  const [acknowledgedRoutineIds, setAcknowledgedRoutineIds] = useState(readAcknowledgedRoutineIds)
  const [conversationFades, setConversationFades] = useState({ top: false, bottom: false })
  const [homePaneWidths, setHomePaneWidths] = useState(DEFAULT_HOME_PANE_WIDTHS)
  const [resizingHomePane, setResizingHomePane] = useState<HomePane>()
  const [browserOpen, setBrowserOpen] = useState(false)
  const [utilityOpen, setUtilityOpen] = useState(false)
  const [browserPaneWidth, setBrowserPaneWidth] = useState<number>()
  const [resizingBrowserPane, setResizingBrowserPane] = useState(false)
  const [utilityTabs, setUtilityTabs] = useState<UtilityTab[]>([])
  const [activeUtilityTabId, setActiveUtilityTabId] = useState<string>()
  const [homeTourRequested, setHomeTourRequested] = useState(readPendingHomeTour)
  const homeTourStartedRef = useRef(false)
  const homeTourDriverRef = useRef<ReturnType<typeof createHomeTour> | undefined>(undefined)
  useErrorToast(error)
  const dockTheme = useDockTheme()
  const [browserState, setBrowserState] = useState<BrowserState>({
    open: false,
    visible: false,
    url: 'about:blank',
    title: '',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    tabs: [],
    downloads: [],
    history: [],
  })
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([])
  const [busyApprovalId, setBusyApprovalId] = useState<string>()
  const listRef = useRef<HTMLElement>(null)
  const composerDockRef = useRef<HTMLDivElement>(null)
  const workspaceShellRef = useRef<HTMLDivElement>(null)
  const accountAreaRef = useRef<HTMLDivElement>(null)
  const accountTriggerRef = useRef<HTMLButtonElement>(null)
  const activeSessionIdRef = useRef<string | undefined>(undefined)
  const draftSessionIdRef = useRef<string | undefined>(undefined)
  const navigationRef = useRef(navigation)
  const homePaneResizeRef = useRef<{ side: HomePane; startX: number; startWidth: number; pointerId: number } | undefined>(undefined)
  const browserPaneResizeRef = useRef<{ startX: number; startWidth: number; pointerId: number } | undefined>(undefined)
  const promptCommands = useMemo(() => buildSkillCommands(availableSkills), [availableSkills])
  const composerProviderNames = useMemo(
    () => new Map((snapshot?.providers ?? []).map((provider) => [provider.id, provider.name])),
    [snapshot?.providers],
  )
  const composerModelOptions = useMemo(() => {
    if (composerModels.length === 0) {
      return [{ key: CONFIGURE_MODELS_KEY, name: t('settings.chooseModel') }]
    }
    return composerModels.map((model) => ({
      key: composerModelKey(model),
      name: model.name,
      tag: composerProviderNames.get(model.providerId) ?? model.providerId,
    }))
  }, [composerModels, composerProviderNames, t])
  const activeComposerModel = composerModels.find((model) => (
    model.providerId === snapshot?.defaultModel?.providerId
    && model.id === snapshot?.defaultModel?.modelId
  ))
  const activeComposerModelKey = activeComposerModel === undefined
    ? composerModelOptions[0]?.key ?? ''
    : composerModelKey(activeComposerModel)
  const composerEfforts = activeComposerModel?.reasoningEfforts ?? []
  const composerEffort = resolveReasoningEffort(snapshot?.defaultReasoningEffort, composerEfforts)
  const composerEffortLabel = composerEffort === undefined ? '' : t(`settings.efforts.${composerEffort}`)
  const composerEffortLabels = composerEfforts.map((effort) => t(`settings.efforts.${effort}`))
  const promptBarSources = useMemo(() => [{
    key: 'files',
    name: t('conversation.filesAndFolders'),
    description: t('conversation.addMenuTitle'),
    icon: Attachment01Icon,
    attach: true,
  }], [t])
  const promptBarCommands = useMemo(() => promptCommands.map((command) => ({
    key: command.value,
    name: command.label,
    ...(command.description === undefined ? {} : { description: command.description }),
  })), [promptCommands])
  const promptBarAccessModes = useMemo(() => [
    {
      key: 'recommended',
      name: t('conversation.accessModeRecommended'),
      description: t('conversation.accessModeRecommendedDescription'),
    },
    {
      key: 'full',
      name: t('conversation.accessModeFull'),
      description: t('conversation.accessModeFullDescription'),
      warning: true,
    },
  ], [t])

  const applyLocation = useCallback((location: AppLocation): void => {
    setView(location.view)
    setSelectedTaskId(location.selectedTaskId)
    setSettingsSection(location.settingsSection)
  }, [])

  const navigateToLocation = useCallback((location: AppLocation): void => {
    const current = navigationRef.current
    const currentLocation = current.entries[current.index]
    if (currentLocation !== undefined && appLocationsEqual(currentLocation, location)) {
      applyLocation(location)
      return
    }

    const untrimmedEntries = [...current.entries.slice(0, current.index + 1), location]
    const entries = untrimmedEntries.slice(-MAX_NAVIGATION_ENTRIES)
    const next = { entries, index: entries.length - 1 }
    navigationRef.current = next
    setNavigation(next)
    applyLocation(location)
  }, [applyLocation])

  const moveNavigation = useCallback((offset: -1 | 1): void => {
    const current = navigationRef.current
    const nextIndex = current.index + offset
    const location = current.entries[nextIndex]
    if (location === undefined) return

    const next = { ...current, index: nextIndex }
    navigationRef.current = next
    setNavigation(next)
    applyLocation(location)
  }, [applyLocation])

  const toggleSidebar = useCallback((): void => {
    const next = !sidebarCollapsed
    setSidebarCollapsed(next)
    persistSidebarCollapsed(next)
  }, [sidebarCollapsed])

  const canGoBack = navigation.index > 0
  const canGoForward = navigation.index < navigation.entries.length - 1

  useEffect(() => {
    let active = true
    void window.barn.permissions.getAccessMode()
      .then((mode) => {
        if (active) setAccessMode(mode)
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason))
      })
    return () => {
      active = false
    }
  }, [])

  const selectComposerAccessMode = useCallback(async (mode: string): Promise<void> => {
    if (mode !== 'recommended' && mode !== 'full') return
    if (mode === accessMode || accessModeBusy) return
    setAccessModeBusy(true)
    try {
      const applied = await window.barn.permissions.setAccessMode(mode)
      setAccessMode(applied)
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setAccessModeBusy(false)
    }
  }, [accessMode, accessModeBusy])

  const syncConversationFades = useCallback((): void => {
    const surface = listRef.current
    if (surface === null) return
    const next = {
      top: surface.scrollTop > 2,
      bottom: surface.scrollHeight - surface.scrollTop - surface.clientHeight > 2,
    }
    setConversationFades((current) => current.top === next.top && current.bottom === next.bottom ? current : next)
  }, [])

  const loadRoutinePage = useCallback(async (options: { resetCursor?: boolean } = {}): Promise<void> => {
    if (routineLoadingRef.current || (options.resetCursor !== true && !routineHasMoreRef.current)) return
    routineLoadingRef.current = true
    setRoutineLoadingMore(true)
    const totalVersion = routineTotalVersionRef.current
    try {
      const before = options.resetCursor === true ? undefined : routineCursorRef.current
      const value: unknown = await window.barn.routines.list({
        limit: ROUTINE_PAGE_SIZE,
        ...(before === undefined ? {} : { before }),
      })
      // The dev renderer can hot-reload ahead of the preload/main process.
      // Accept the old array response until the app is restarted.
      const page: RoutineNotificationPage = Array.isArray(value)
        ? { items: value as RoutineNotification[], total: value.length }
        : value as RoutineNotificationPage
      for (const notification of page.items) routineKnownIdsRef.current.add(notification.id)
      setRoutineNotifications((current) => mergeRoutineNotifications(current, page.items))
      const last = page.items.at(-1)
      if (last !== undefined && (!options.resetCursor || routineCursorRef.current === undefined)) {
        routineCursorRef.current = { createdAt: last.createdAt, id: last.id }
      }
      if (routineTotalVersionRef.current === totalVersion) setRoutineTotal(page.total)
      const hasMore = page.items.length === ROUTINE_PAGE_SIZE || routineKnownIdsRef.current.size < page.total
      routineHasMoreRef.current = hasMore
      setRoutineHasMore(hasMore)
    } catch (reason) {
      setError(errorMessage(reason, t))
    } finally {
      routineLoadingRef.current = false
      setRoutineLoadingMore(false)
    }
  }, [t])

  function removeRoutineNotification(routineId: string): void {
    if (routineKnownIdsRef.current.delete(routineId)) {
      setRoutineTotal((current) => Math.max(0, current - 1))
    }
    setRoutineNotifications((current) => current.filter((notification) => notification.id !== routineId))
  }

  useEffect(() => {
    let active = true
    void window.barn.models.getConfiguredModels()
      .then((models) => {
        if (active) setComposerModels(models)
      })
      .catch((reason: unknown) => {
        if (active) setError(errorMessage(reason, t))
      })
    return () => {
      active = false
    }
  }, [snapshot, t])

  useEffect(() => {
    void initializeAppLanguage()
    const applyTheme = (state: { shouldUseDarkColors: boolean }): void => {
      document.documentElement.dataset.theme = state.shouldUseDarkColors ? 'dark' : 'light'
    }
    void window.barn.theme.getState().then(applyTheme).catch(() => undefined)
    const unsubscribeTheme = window.barn.theme.onChange(applyTheme)
    void window.barn.models.getSnapshot()
      .then(setSnapshot)
      .catch((reason: unknown) => setError(errorMessage(reason, t)))
    void window.barn.sessions.list()
      .then(setSessions)
      .catch((reason: unknown) => setError(errorMessage(reason, t)))
    void window.barn.tasks.list()
      .then((value) => {
        setTasks(value)
        setTaskError(undefined)
      })
      .catch((reason: unknown) => setTaskError(errorMessage(reason, t)))
      .finally(() => setTasksLoading(false))
    void window.barn.tasks.listProgress()
      .then((value) => setTaskProgress(Object.fromEntries(value.map((progress) => [progress.taskId, progress]))))
      .catch(() => undefined)
    const unsubscribeTasks = window.barn.tasks.onEvent(handleTaskEvent)
    const unsubscribeRoutines = window.barn.routines.onEvent((event) => {
      routineTotalVersionRef.current++
      setRoutineTotal((current) => event.total ?? (
        event.type === 'routine.created' ? current + 1 : Math.max(0, current - 1)
      ))
      if (event.type === 'routine.created') {
        routineKnownIdsRef.current.add(event.notification.id)
        setRoutineNotifications((current) => [
          event.notification,
          ...current.filter((notification) => notification.id !== event.notification.id),
        ])
        return
      }
      routineKnownIdsRef.current.delete(event.notification.id)
      setRoutineNotifications((current) => current.filter((notification) => notification.id !== event.notification.id))
    })
    void loadRoutinePage({ resetCursor: true })
    const unsubscribeThread = window.barn.threads.onEvent((event) => {
      setThreadMessages((current) => upsertVisibleMessage(current, event.message))
    })
    void window.barn.threads.getSnapshot()
      .then((threadSnapshot) => setThreadMessages(threadSnapshot.messages))
      .catch((reason: unknown) => setError(errorMessage(reason, t)))
    const unsubscribeRouter = window.barn.router.onEvent((event) => {
      if (event.type === 'router.request-updated') {
        setRouterRequests((current) => upsertRouterRequest(current, event.request))
        if (event.request.status === 'completed' || event.request.status === 'failed') {
          void refreshThreadSnapshot()
        }
        return
      }
      if (event.type === 'router.execution-started') {
        activeSessionIdRef.current = event.executionSessionId
        setActiveSessionId(event.executionSessionId)
        setPending(true)
        setLiveParts([])
        return
      }
      setPending(false)
    })
    void window.barn.router.getSnapshot()
      .then((routerSnapshot) => setRouterRequests(routerSnapshot.requests))
      .catch((reason: unknown) => setError(errorMessage(reason, t)))
    const reloadSkills = (): void => {
      void window.barn.skills.list().then(setAvailableSkills).catch(() => undefined)
    }
    reloadSkills()
    const unsubscribeSkills = window.barn.skills.onEvent(reloadSkills)
    return () => {
      unsubscribeTheme()
      unsubscribeTasks()
      unsubscribeRoutines()
      unsubscribeThread()
      unsubscribeRouter()
      unsubscribeSkills()
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === 'k') {
        event.preventDefault()
        setCommandOpen((current) => !current)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    if (!accountOpen) return

    const closeOnOutsidePointer = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      const targetElement = target instanceof Element ? target : target.parentElement
      const insideAccount = accountAreaRef.current?.contains(target) ?? false
      const insideLanguageMenu = targetElement?.closest('.language-submenu') !== null
      if (accountOpen && !insideAccount && !insideLanguageMenu) setAccountOpen(false)
    }

    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (document.querySelector('.language-submenu') !== null) return
      event.preventDefault()
      if (accountOpen) {
        setAccountOpen(false)
        accountTriggerRef.current?.focus()
      }
    }

    document.addEventListener('pointerdown', closeOnOutsidePointer)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointer)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [accountOpen])

  useLayoutEffect(() => {
    const dock = composerDockRef.current
    const surface = listRef.current
    if (dock === null || surface === null) return
    let frame: number | undefined
    const syncComposerSpace = (): void => {
      const distanceFromBottom = surface.scrollHeight - surface.scrollTop - surface.clientHeight
      const keepAtBottom = distanceFromBottom <= 96
      const dockHeight = Math.ceil(dock.getBoundingClientRect().height)
      const safeBottom = Math.max(64, dockHeight - 38)
      surface.style.setProperty('--composer-safe-bottom', `${safeBottom}px`)
      surface.parentElement?.style.setProperty('--composer-safe-bottom', `${safeBottom}px`)
      if (!keepAtBottom) {
        syncConversationFades()
        return
      }
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        surface.scrollTop = surface.scrollHeight
        syncConversationFades()
      })
    }
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(syncComposerSpace)
    observer?.observe(dock)
    const initialFrame = requestAnimationFrame(syncComposerSpace)
    return () => {
      cancelAnimationFrame(initialFrame)
      if (frame !== undefined) cancelAnimationFrame(frame)
      observer?.disconnect()
    }
  }, [browserOpen, syncConversationFades, utilityOpen, view])

  useEffect(() => {
    const surface = listRef.current
    if (surface === null) return
    syncConversationFades()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(syncConversationFades)
    observer?.observe(surface)
    const content = surface.querySelector('.message-list')
    if (content !== null) observer?.observe(content)
    return () => observer?.disconnect()
  }, [browserOpen, liveParts, messages, syncConversationFades, threadMessages, utilityOpen, view])

  useEffect(() => {
    const timers = new WeakMap<HTMLElement, number>()
    const onScroll = (event: Event): void => {
      const target = event.target
      if (!(target instanceof HTMLElement)) return
      target.classList.add('is-scrolling')
      const previous = timers.get(target)
      if (previous !== undefined) window.clearTimeout(previous)
      timers.set(target, window.setTimeout(() => {
        target.classList.remove('is-scrolling')
        timers.delete(target)
      }, 700))
    }
    document.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [])

  useEffect(() => {
    activeSessionIdRef.current = activeSessionId
    setMessages([])
    setLiveParts([])
    setAttachments([])
    if (activeSessionId === undefined) return
    void loadSession(activeSessionId)
  }, [activeSessionId])

  useEffect(() => {
    if (activeSessionId === undefined) return
    const session = sessions.find((item) => item.id === activeSessionId)
    if (session?.workingDirectory !== undefined) setWorkingDirectory(session.workingDirectory)
  }, [activeSessionId, sessions])

  useEffect(() => {
    if (activeSessionId === undefined) return
    const session = sessions.find((item) => item.id === activeSessionId)
    if (session?.hasUnreadResult !== true) return
    setSessions((current) => current.map((item) => (
      item.id === activeSessionId ? { ...item, hasUnreadResult: false } : item
    )))
    void window.barn.sessions.markRead(activeSessionId)
      .then((updated) => setSessions((current) => upsertSession(current, updated)))
      .catch((reason: unknown) => setError(errorMessage(reason, t)))
  }, [activeSessionId, sessions])

  useEffect(() => {
    return window.barn.sessions.onEvent(handleLiveEvent)
  }, [])
  useEffect(() => {
    const upsert = (approval: ApprovalRequest): void => {
      setApprovals((current) => {
        const rest = current.filter((entry) => entry.id !== approval.id)
        return [approval, ...rest]
      })
    }
    const unsubscribe = window.barn.approvals.onChange(upsert)
    void window.barn.approvals.listPending().then(setApprovals)
      .catch((reason: unknown) => setError(errorMessage(reason, t)))
    return unsubscribe
  }, [])

  useEffect(() => {
    const unsubscribe = window.barn.browser.onEvent((event) => {
      setBrowserState(event.state)
      setBrowserOpen(event.state.visible)
      if (event.state.visible) setUtilityOpen(false)
    })
    void window.barn.browser.getState()
      .then((state) => {
        setBrowserState(state)
        setBrowserOpen(state.visible)
      })
      .catch((reason: unknown) => setError(errorMessage(reason, t)))
    return unsubscribe
  }, [])

  useEffect(() => window.barn.lifecycle.onShowTasks(() => {
    navigateToLocation({ view: 'tasks' })
  }), [navigateToLocation])

  useLayoutEffect(() => {
    const element = listRef.current
    if (element === null) return
    let secondFrame: number | undefined
    const firstFrame = requestAnimationFrame(() => {
      element.scrollTop = element.scrollHeight
      secondFrame = requestAnimationFrame(() => {
        element.scrollTop = element.scrollHeight
        syncConversationFades()
      })
    })
    return () => {
      cancelAnimationFrame(firstFrame)
      if (secondFrame !== undefined) cancelAnimationFrame(secondFrame)
    }
  }, [activeSessionId, browserOpen, messages, liveParts, syncConversationFades, threadMessages, utilityOpen, view])

  useLayoutEffect(() => {
    const container = listRef.current
    if (container === null) return
    let frame: number | undefined
    const alignGuideLines = (): void => {
      const userMessages = new Map(
        [...container.querySelectorAll<HTMLElement>('.chat-message.user[data-message-key]')]
          .map((message) => [message.dataset.messageKey, message]),
      )
      for (const run of container.querySelectorAll<HTMLElement>('.assistant-reply-run[data-source-message-key]')) {
        const key = run.dataset.sourceMessageKey
        const user = key === undefined ? undefined : userMessages.get(key)
        if (user === undefined) continue
        const runRect = run.getBoundingClientRect()
        const guideTop = lastTextLineCenter(user) - runRect.top
        run.style.setProperty('--reply-guide-top', `${Math.round(guideTop)}px`)
      }
    }
    const schedule = (): void => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = requestAnimationFrame(alignGuideLines)
    }
    schedule()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(schedule)
    const messageList = container.querySelector('.message-list')
    if (messageList !== null) observer?.observe(messageList)
    window.addEventListener('resize', schedule)
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      observer?.disconnect()
      window.removeEventListener('resize', schedule)
    }
  }, [browserOpen, liveParts, messages, threadMessages, utilityOpen, view])

  async function refreshThreadSnapshot(): Promise<void> {
    try {
      const threadSnapshot = await window.barn.threads.getSnapshot()
      setThreadMessages((current) => mergeVisibleMessageSnapshots(current, threadSnapshot.messages))
    } catch {
      // Router terminal events already have a durable message; a transient refresh
      // failure must not erase the current visible conversation.
    }
  }

  async function loadSession(sessionId: string): Promise<void> {
    try {
      const events = await window.barn.sessions.getEvents(sessionId)
      setMessages(messagesFromEvents(events))
    } catch (reason) {
      setError(errorMessage(reason, t))
    }
  }

  function handleTaskEvent(event: TaskLiveEvent): void {
    if (event.type === 'task.updated') {
      setTasks((current) => upsertTask(current, event.task))
      return
    }
    setTaskProgress((current) => ({ ...current, [event.progress.taskId]: event.progress }))
  }

  function handleLiveEvent(event: SessionLiveEvent): void {
    const sessionId = activeSessionIdRef.current
    if (event.type === 'session.updated') {
      setSessions((current) => upsertSession(current, event.session))
      if (event.session.id === sessionId) {
        setPending(event.session.status === 'running')
        void loadSession(sessionId)
      }
      return
    }
    if (event.sessionId !== sessionId) return

    if (event.type === 'assistant.delta') {
      setLiveParts((current) => applyLiveEvent(current, event))
      return
    }
    if (event.type === 'assistant.thinking') {
      setLiveParts((current) => applyLiveEvent(current, event))
      return
    }
    if (event.type === 'tool.started') {
      setLiveParts((current) => applyLiveEvent(current, event))
      return
    }
    if (event.type === 'tool.finished') {
      setLiveParts((current) => applyLiveEvent(current, event))
      return
    }
    if (event.type === 'run.status') {
      setPending(event.status === 'running')
      if (event.status !== 'running') {
        void loadSession(sessionId).finally(() => setLiveParts([]))
        if (event.status === 'failed') setError(event.error ?? t('conversation.runFailed'))
      }
    }
  }

  async function sendPrompt(value: string): Promise<void> {
    const text = value.trim()
    if (text.length === 0 || modelSelectionBusy) return
    const filesToSend = attachments
    const clientMessageId = crypto.randomUUID()
    setInput('')
    setAttachments([])
    setError(undefined)
    try {
      const result = await window.barn.router.submit({
        text,
        clientMessageId,
        ...(filesToSend.length === 0 ? {} : { attachments: filesToSend }),
        ...(workingDirectory === undefined ? {} : { workingDirectory }),
        locale: document.documentElement.lang === 'zh-CN' ? 'zh-CN' : 'en',
      })
      setRouterRequests((current) => upsertRouterRequest(current, result.request))
    } catch (reason) {
      setInput(text)
      setAttachments(filesToSend)
      setError(errorMessage(reason, t))
    }
  }

  async function selectComposerModel(modelKey: string): Promise<void> {
    if (modelKey === CONFIGURE_MODELS_KEY) {
      navigateToLocation({ view: 'settings', settingsSection: 'models' })
      return
    }
    const model = composerModels.find((candidate) => composerModelKey(candidate) === modelKey)
    if (model === undefined || modelSelectionBusy) return
    const sameModel = snapshot?.defaultModel?.providerId === model.providerId
      && snapshot.defaultModel.modelId === model.id
    const effort = resolveReasoningEffort(
      sameModel ? snapshot?.defaultReasoningEffort : undefined,
      model.reasoningEfforts,
    )
    if (sameModel && effort === composerEffort) return
    setModelSelectionBusy(true)
    try {
      setSnapshot(await window.barn.models.setDefault({
        providerId: model.providerId,
        modelId: model.id,
        reasoningEffort: effort,
      }))
    } catch (reason) {
      setError(errorMessage(reason, t))
    } finally {
      setModelSelectionBusy(false)
    }
  }

  async function selectComposerEffort(label: string): Promise<void> {
    if (activeComposerModel === undefined || modelSelectionBusy) return
    const effort = activeComposerModel.reasoningEfforts.find(
      (candidate) => t(`settings.efforts.${candidate}`) === label,
    )
    if (effort === undefined || effort === composerEffort) return
    setModelSelectionBusy(true)
    try {
      setSnapshot(await window.barn.models.setDefault({
        providerId: activeComposerModel.providerId,
        modelId: activeComposerModel.id,
        reasoningEffort: effort,
      }))
    } catch (reason) {
      setError(errorMessage(reason, t))
    } finally {
      setModelSelectionBusy(false)
    }
  }

  function trySkill(skill: SkillSummary): void {
    const command = commandForSkill(skill, promptCommands)
      ?? buildSkillCommands([skill])[0]
    setInput(command === undefined ? `${skill.name} ` : `${command.value} `)
    navigateToLocation({ view: 'conversation' })
  }

  async function attachFiles(): Promise<void> {
    const sessionId = activeSessionId ?? draftSessionId()
    try {
      const selected = await window.barn.sessions.attach(sessionId)
      setAttachments((current) => [...current, ...selected])
    } catch (reason) {
      setError(errorMessage(reason, t))
    }
  }

  async function attachDroppedFiles(files: File[]): Promise<void> {
    const sessionId = activeSessionId ?? draftSessionId()
    try {
      const paths = files.map((file) => window.barn.sessions.pathForFile(file)).filter((path) => path.length > 0)
      if (paths.length === 0) return
      const selected = await window.barn.sessions.attachPaths(sessionId, paths)
      setAttachments((current) => [...current, ...selected])
    } catch (reason) {
      setError(errorMessage(reason, t))
    }
  }

  function acknowledgeRoutine(routineId: string): void {
    if (routineNotifications.some((notification) => notification.id === routineId)) {
      void window.barn.routines.acknowledge(routineId)
        .then(() => removeRoutineNotification(routineId))
        .catch((reason: unknown) => setError(errorMessage(reason, t)))
      return
    }
    setAcknowledgedRoutineIds((current) => {
      if (current.has(routineId)) return current
      const next = new Set(current)
      next.add(routineId)
      persistAcknowledgedRoutineIds(next)
      return next
    })
  }

  function openRoutine(routineId: string): void {
    const durable = routineNotifications.find((notification) => notification.id === routineId)
    if (durable !== undefined) {
      // The card title is the concise action. Its hidden prompt is a complete
      // agent request with source context, which is too much to edit in full.
      navigateToLocation({ view: 'conversation' })
      setInput(durable.title)
      requestAnimationFrame(() => {
        document.querySelector<HTMLElement>('.barn-prompt-inline .prompt-input-editor')?.focus()
      })
      return
    }
    const surface = listRef.current
    if (surface === null) return
    const message = [...surface.querySelectorAll<HTMLElement>('.chat-message[data-message-key]')]
      .find((candidate) => candidate.dataset.messageKey === routineId)
    message?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  async function toggleBrowser(): Promise<void> {
    try {
      const state = browserOpen
        ? await window.barn.browser.close()
        : await window.barn.browser.open()
      setBrowserState(state)
      setBrowserOpen(state.open)
    } catch (reason) {
      setError(errorMessage(reason, t))
    }
  }

  async function navigateBrowser(url: string): Promise<void> {
    try {
      const state = await window.barn.browser.navigate(url)
      setBrowserState(state)
      setBrowserOpen(state.open)
    } catch (reason) {
      setError(errorMessage(reason, t))
      throw reason
    }
  }

  async function navigateFromUtility(url: string): Promise<void> {
    await navigateBrowser(url)
    setUtilityOpen(false)
  }

  async function refreshTasks(): Promise<void> {
    setTasksLoading(true)
    try {
      const nextTasks = await window.barn.tasks.list()
      setTasks(nextTasks)
      await loadRoutinePage({ resetCursor: true })
      setTaskError(undefined)
    } catch (reason) {
      setTaskError(errorMessage(reason, t))
    } finally {
      setTasksLoading(false)
    }
  }

  async function openArtifact(path: string): Promise<void> {
    try {
      await window.barn.artifacts.open(path)
    } catch (reason) {
      setError(errorMessage(reason, t))
    }
  }

  async function revealArtifact(path: string): Promise<void> {
    try {
      await window.barn.artifacts.reveal(path)
    } catch (reason) {
      setError(errorMessage(reason, t))
    }
  }

  async function openResultLink(url: string): Promise<void> {
    try {
      const state = await window.barn.browser.open(url)
      setBrowserState(state)
      setBrowserOpen(state.open)
    } catch (reason) {
      setError(errorMessage(reason, t))
    }
  }

  async function browserHistory(direction: 'back' | 'forward'): Promise<void> {
    try {
      const state = direction === 'back'
        ? await window.barn.browser.back()
        : await window.barn.browser.forward()
      setBrowserState(state)
    } catch (reason) {
      setError(errorMessage(reason, t))
    }
  }

  function handleBrowserQuickAction(action: BrowserQuickAction): void {
    if (action === 'files') {
      void attachFiles()
      return
    }
    if (action === 'terminal') void openUtilityTab('terminal')
  }

  async function openUtilityTab(type: UtilityTabType): Promise<void> {
    let tab: UtilityTab | undefined
    if (type === 'terminal') {
      tab = utilityTabs.find((candidate) => candidate.type === 'terminal')
      if (tab === undefined) {
        tab = { id: crypto.randomUUID(), type: 'terminal', title: t('browser.terminal') }
        setUtilityTabs((current) => [...current, tab!])
      }
    } else if (type === 'empty') {
      tab = { id: crypto.randomUUID(), type: 'empty', title: t('browser.newTab') }
      setUtilityTabs((current) => [...current, tab!])
    }
    if (tab === undefined) return
    setActiveUtilityTabId(tab.id)
    setUtilityOpen(true)
    if (browserOpen) {
      try {
        const state = await window.barn.browser.close()
        setBrowserState(state)
        setBrowserOpen(false)
      } catch (reason) {
        setError(errorMessage(reason, t))
      }
    }
  }

  function closeUtilityTab(tabId: string): void {
    const index = utilityTabs.findIndex((tab) => tab.id === tabId)
    const next = utilityTabs.filter((tab) => tab.id !== tabId)
    setUtilityTabs(next)
    if (activeUtilityTabId === tabId) {
      const fallback = next[Math.min(index, next.length - 1)]
      setActiveUtilityTabId(fallback?.id)
      if (fallback === undefined) setUtilityOpen(false)
    }
  }

  async function newBrowserTab(): Promise<void> {
    try {
      const state = await window.barn.browser.newTab()
      setBrowserState(state)
      setBrowserOpen(state.open)
    } catch (reason) {
      setError(errorMessage(reason, t))
    }
  }

  async function activateBrowserTab(tabId: string): Promise<void> {
    try {
      setBrowserState(await window.barn.browser.activateTab(tabId))
    } catch (reason) {
      setError(errorMessage(reason, t))
    }
  }

  async function resolveBrowserApproval(decision: 'approved' | 'denied'): Promise<void> {
    const approval = approvals.find((entry) => entry.status === 'pending' && entry.title === 'Approve browser action')
    if (approval === undefined) return
    try {
      const resolved = await window.barn.approvals.resolve(approval.id, decision)
      setApprovals((current) => [resolved, ...current.filter((entry) => entry.id !== resolved.id)])
    } catch (reason) {
      setError(errorMessage(reason, t))
    }
  }

  async function resolveTaskApproval(approval: ApprovalRequest, decision: 'approved' | 'denied'): Promise<void> {
    setBusyApprovalId(approval.id)
    setError(undefined)
    try {
      const resolved = await window.barn.approvals.resolve(approval.id, decision)
      setApprovals((current) => [resolved, ...current.filter((entry) => entry.id !== resolved.id)])
    } catch (reason) {
      setError(errorMessage(reason, t))
    } finally {
      setBusyApprovalId(undefined)
    }
  }

  async function revealBrowserDownload(downloadId: string): Promise<void> {
    try {
      await window.barn.browser.revealDownload(downloadId)
    } catch (reason) {
      setError(errorMessage(reason, t))
    }
  }

  async function closeBrowserTab(tabId: string): Promise<void> {
    try {
      const state = await window.barn.browser.closeTab(tabId)
      setBrowserState(state)
      setBrowserOpen(state.open)
    } catch (reason) {
      setError(errorMessage(reason, t))
    }
  }

  async function reloadBrowser(): Promise<void> {
    try {
      setBrowserState(await window.barn.browser.reload())
    } catch (reason) {
      setError(errorMessage(reason, t))
    }
  }

  const activeSession = sessions.find((session) => session.id === activeSessionId)
  const commandKey = window.barn.platform === 'darwin' ? '⌘' : 'Ctrl'
  const running = pending || activeSession?.status === 'running'
  const liveText = new Set(liveParts.flatMap((part) => part.type === 'text' ? [part.text.trim()] : []))
  const displayMessages = threadMessages.length > 0
    ? mergeThreadAndSessionMessages(threadMessages, messages).filter((message) => (
      liveParts.length === 0
      || !liveText.has(message.parts.flatMap((part) => part.type === 'text' ? [part.text.trim()] : []).join('\n'))
    ))
    : messages
  const conversationTaskIds = useMemo(() => {
    const ids: string[] = []
    const seen = new Set<string>()
    for (const message of displayMessages) {
      for (const taskRef of message.taskRefs ?? []) {
        if (taskRef.role !== 'created' || seen.has(taskRef.taskId)) continue
        seen.add(taskRef.taskId)
        ids.push(taskRef.taskId)
      }
    }
    return ids
  }, [displayMessages])
  const conversationTasks = useMemo(
    () => conversationTaskIds.flatMap((taskId) => {
      const task = tasks.find((candidate) => candidate.id === taskId)
      return task === undefined ? [] : [task]
    }),
    [conversationTaskIds, tasks],
  )
  const displayLiveParts = liveParts
  const rightPanelOpen = browserOpen || utilityOpen

  useLayoutEffect(() => {
    if (!rightPanelOpen) return
    const shell = workspaceShellRef.current
    if (shell === null) return
    const syncWidth = (): void => {
      setBrowserPaneWidth((current) => {
        const requestedWidth = current ?? Math.round(shell.clientWidth * 0.58)
        const nextWidth = clampBrowserPaneWidth(requestedWidth, shell.clientWidth)
        return current === nextWidth ? current : nextWidth
      })
    }
    syncWidth()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(syncWidth)
    observer.observe(shell)
    return () => observer.disconnect()
  }, [rightPanelOpen])

  useEffect(() => {
    if (!homeTourRequested || view !== 'conversation' || rightPanelOpen) return
    let disposed = false
    const timer = window.setTimeout(() => {
      if (disposed || homeTourStartedRef.current) return
      if (document.querySelector('[data-tour="navigation"]') === null) return
      homeTourStartedRef.current = true
      const tour = createHomeTour({
        t,
        onFinished: () => {
          completeHomeTour()
          homeTourStartedRef.current = false
          homeTourDriverRef.current = undefined
          setHomeTourRequested(false)
        },
      })
      homeTourDriverRef.current = tour
      tour.drive()
    }, 650)
    return () => {
      disposed = true
      window.clearTimeout(timer)
      const tour = homeTourDriverRef.current
      if (tour?.isActive()) tour.destroy()
      homeTourDriverRef.current = undefined
    }
  }, [homeTourRequested, rightPanelOpen, t, view])

  function replayHomeTour(): void {
    homeTourStartedRef.current = false
    setAccountOpen(false)
    if (sidebarCollapsed) {
      setSidebarCollapsed(false)
      persistSidebarCollapsed(false)
    }
    navigateToLocation({ view: 'conversation' })
    setHomeTourRequested(true)
  }
  const pendingApprovals = approvals.filter((approval) => approval.status === 'pending')
  const browserApproval = pendingApprovals.find((approval) => approval.title === 'Approve browser action')
  const conversationApprovals = pendingApprovals.filter((approval) => (
    approval.title !== 'Approve browser action' || approval.taskId !== undefined
  ))
  const taskCenterApprovals = pendingApprovals.filter((approval) => approval.title !== 'Approve browser action')
  const routineMessages = displayMessages
    .filter((message) => message.routineDelivery === true && !acknowledgedRoutineIds.has(message.key))
    .slice(-20)
    .toReversed()
    .map((message) => {
      const text = message.parts
        .flatMap((part) => part.type === 'text' ? [part.text] : [])
        .join(' ')
        .trim()
      return {
        id: message.key,
        title: message.routineTitle ?? text,
        ...(message.routinePrompt === undefined ? {} : { quote: message.routinePrompt }),
        ...(message.routineRecurrence === undefined ? {} : { recurrence: message.routineRecurrence }),
        ...(message.createdAt === undefined ? {} : { deliveredAt: message.createdAt }),
      }
    })
  const routines = [
    ...routineNotifications.map((notification) => ({
      id: notification.id,
      title: notification.title,
      quote: formatRoutineQuote(notification.quote),
      sourceLabel: notification.sourceLabel,
      provider: notification.provider,
      deliveredAt: notification.createdAt,
    })),
    ...routineMessages,
  ].toSorted((left, right) => (right.deliveredAt ?? '').localeCompare(left.deliveredAt ?? ''))
  const workTasks = tasks.filter((task) => task.kind !== 'reminder')
  const needsYouCount = workTasks.filter((task) => (
    task.status === 'proposed'
    || task.status === 'failed'
    || (task.status === 'waiting' && task.waitingReason !== 'approval')
  )).length
  const messageActivity = resolveMessageActivity(routerRequests, tasks, pending)
  const progressClock = useProgressClock(messageActivity?.kind === 'task')
  const activeProgress = messageActivity?.kind === 'task' ? taskProgress[messageActivity.task.id] : undefined
  const activityProgressLabel = taskProgressLabel(t, activeProgress)
  const activityElapsed = taskElapsedLabel(t, activeProgress, progressClock)
  const activityBaseDetail = messageActivity?.kind === 'task'
    ? t(
        messageActivity.activeTaskCount > 1
          ? messageActivity.task.status === 'queued'
            ? 'conversation.taskProgressQueuedMore'
            : 'conversation.taskProgressRunningMore'
          : messageActivity.task.status === 'queued'
            ? 'conversation.taskProgressQueued'
            : 'conversation.taskProgressRunning',
        { title: messageActivity.task.title, count: messageActivity.activeTaskCount },
      )
    : undefined
  const activityDetail = [activityBaseDetail, activityProgressLabel, activityElapsed]
    .filter((value): value is string => value !== undefined && value.length > 0)
    .join(' · ') || undefined
  const hasStreamingAssistantText = displayLiveParts.some((part) => part.type === 'text' && part.text.trim().length > 0)
  const showMessageActivity = messageActivity !== undefined && !hasStreamingAssistantText
  const conversationIdle = displayMessages.length === 0
    && displayLiveParts.length === 0
    && !running
    && messageActivity === undefined
  const completedDisplayMessages = displayMessages.filter((message) => {
    if (
      message.role === 'assistant'
      && message.resultCard?.kind === 'task'
      && (message.resultCard.meta === '由 Router 委派' || message.resultCard.meta === 'Router delegated this request')
    ) {
      return false
    }
    if (message.role !== 'assistant' || message.taskId === undefined || message.resultCard?.kind !== 'task') return true
    const task = tasks.find((candidate) => candidate.id === message.taskId)
    return task === undefined || !isExecutingTask(task)
  })
  const renderEntries = conversationRenderEntries(completedDisplayMessages)
  const activityState = messageActivity?.kind === 'task' ? 'working' : 'composing'
  const activityLabel = messageActivity?.kind === 'task'
    ? messageActivity.task.status === 'queued'
      ? t('conversation.taskQueued')
      : t('conversation.taskWorking')
    : t('conversation.thinkingNow')

  function renderUserMessage(message: ChatMessage) {
    return (
      <MessageBubble
        aria-label={t('conversation.userMessage')}
        align="end"
        className={`chat-message thread-message ${message.role}${message.isError ? ' error' : ''}`}
        data-message-key={message.key}
        key={message.key}
        role="article"
        variant="ghost"
      >
        <ConversationParts
          parts={message.parts}
          role={message.role}
          keyPrefix={message.key}
        />
        {message.attachments.length > 0 && (
          <div className="message-attachments">
            {message.attachments.map((file) => {
              const name = attachmentDisplayName(file)
              return (
                <span className="message-attachment" key={`${message.key}:${file.path}`} title={name}>
                  {file.kind === 'directory' ? <Folder size={11} /> : <Paperclip size={11} />}
                  <span>{name}</span>
                  {file.size > 0 && <small>{formatFileSize(file.size)}</small>}
                </span>
              )
            })}
          </div>
        )}
      </MessageBubble>
    )
  }

  function renderAssistantMessage(message: ChatMessage) {
    return (
      <MessageBubble
        aria-label={t('conversation.barnMessage')}
        align="start"
        className={`chat-message thread-message ${message.role}${message.isError ? ' error' : ''}`}
        data-message-key={message.key}
        role="article"
        variant="ghost"
      >
        <ConversationParts
          parts={message.parts}
          role={message.role}
          keyPrefix={message.key}
        />
        {message.taskRefs?.some((taskRef) => taskRef.role === 'created') && (
          <div className="conversation-task-cards">
            {message.taskRefs
              .filter((taskRef) => taskRef.role === 'created')
              .map((taskRef) => {
                const task = tasks.find((candidate) => candidate.id === taskRef.taskId)
                return (
                  <ConversationTaskCard
                    key={`${message.key}:${taskRef.taskId}`}
                    refValue={taskRef}
                    task={task}
                    progress={taskProgress[taskRef.taskId]}
                    onOpen={openTask}
                  />
                )
              })}
          </div>
        )}
        {message.resultCard !== undefined && (() => {
          const task = message.taskId === undefined
            ? undefined
            : tasks.find((candidate) => candidate.id === message.taskId)
          const card = task !== undefined && message.resultCard?.kind === 'task'
            ? { ...message.resultCard, status: t(`tasks.status.${task.status}`) }
            : message.resultCard
          return (
            <AssistantResult
              card={card}
              onOpenLink={(url) => void openResultLink(url)}
              onOpenFile={(path) => void openArtifact(path)}
              onRevealFile={(path) => void revealArtifact(path)}
              {...(task === undefined ? {} : { onOpenTask: () => openTask(task) })}
            />
          )
        })()}
      </MessageBubble>
    )
  }

  function replyQuotePreview(message: ChatMessage): string {
    const text = message.parts
      .flatMap((part) => part.type === 'text' ? [part.text] : [])
      .join(' ')
      .replaceAll(/\s+/g, ' ')
      .trim()
    if (text.length > 0) return text.length > 72 ? `${text.slice(0, 71)}…` : text
    const attachment = message.attachments[0]
    return attachment === undefined ? t('conversation.userMessage') : attachmentDisplayName(attachment)
  }

  function openTask(task: Task): void {
    setCommandOpen(false)
    navigateToLocation({ view: 'task-detail', selectedTaskId: task.id })
  }

  function draftSessionId(): string {
    draftSessionIdRef.current ??= crypto.randomUUID()
    return draftSessionIdRef.current
  }

  function beginHomePaneResize(side: HomePane, event: ReactPointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    homePaneResizeRef.current = {
      side,
      startX: event.clientX,
      startWidth: homePaneWidths[side],
      pointerId: event.pointerId,
    }
    setResizingHomePane(side)
  }

  function moveHomePaneResize(event: ReactPointerEvent<HTMLDivElement>): void {
    const active = homePaneResizeRef.current
    if (active === undefined || active.pointerId !== event.pointerId) return
    const physicalDelta = event.clientX - active.startX
    const widthDelta = active.side === 'routines' ? physicalDelta : -physicalDelta
    const nextWidth = clampPaneWidth(active.side, active.startWidth + widthDelta)
    setHomePaneWidths((current) => current[active.side] === nextWidth ? current : { ...current, [active.side]: nextWidth })
  }

  function finishHomePaneResize(event: ReactPointerEvent<HTMLDivElement>): void {
    const active = homePaneResizeRef.current
    if (active === undefined || active.pointerId !== event.pointerId) return
    homePaneResizeRef.current = undefined
    setResizingHomePane(undefined)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  function nudgeHomePane(side: HomePane, event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const physicalDelta = event.key === 'ArrowRight' ? 16 : -16
    const widthDelta = side === 'routines' ? physicalDelta : -physicalDelta
    setHomePaneWidths((current) => ({
      ...current,
      [side]: clampPaneWidth(side, current[side] + widthDelta),
    }))
  }

  function resetHomePane(side: HomePane): void {
    setHomePaneWidths((current) => ({ ...current, [side]: DEFAULT_HOME_PANE_WIDTHS[side] }))
  }

  function beginBrowserPaneResize(event: ReactPointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return
    const shell = workspaceShellRef.current
    if (shell === null) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    const startWidth = clampBrowserPaneWidth(
      browserPaneWidth ?? Math.round(shell.clientWidth * 0.58),
      shell.clientWidth,
    )
    browserPaneResizeRef.current = {
      startX: event.clientX,
      startWidth,
      pointerId: event.pointerId,
    }
    setBrowserPaneWidth(startWidth)
    setResizingBrowserPane(true)
  }

  function moveBrowserPaneResize(event: ReactPointerEvent<HTMLDivElement>): void {
    const active = browserPaneResizeRef.current
    const shell = workspaceShellRef.current
    if (active === undefined || shell === null || active.pointerId !== event.pointerId) return
    const nextWidth = clampBrowserPaneWidth(
      active.startWidth - (event.clientX - active.startX),
      shell.clientWidth,
    )
    setBrowserPaneWidth((current) => current === nextWidth ? current : nextWidth)
  }

  function finishBrowserPaneResize(event: ReactPointerEvent<HTMLDivElement>): void {
    const active = browserPaneResizeRef.current
    if (active === undefined || active.pointerId !== event.pointerId) return
    browserPaneResizeRef.current = undefined
    setResizingBrowserPane(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  function nudgeBrowserPane(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const shell = workspaceShellRef.current
    if (shell === null) return
    const delta = event.key === 'ArrowLeft' ? 16 : -16
    const currentWidth = browserPaneWidth ?? DEFAULT_BROWSER_PANE_WIDTH
    setBrowserPaneWidth(clampBrowserPaneWidth(currentWidth + delta, shell.clientWidth))
  }

  function resetBrowserPane(): void {
    const shell = workspaceShellRef.current
    const shellWidth = shell?.clientWidth ?? window.innerWidth
    setBrowserPaneWidth(clampBrowserPaneWidth(Math.round(shellWidth * 0.58), shellWidth))
  }

  const appShellClassName = [
    'app-shell',
    'secretary-shell',
    'js',
    sidebarCollapsed ? 'sidebar-collapsed' : '',
    window.barn.platform === 'darwin' ? 'platform-darwin' : '',
  ].filter(Boolean).join(' ')
  const workspaceShellClassName = rightPanelOpen ? 'workspace-shell browser-open' : 'workspace-shell'
  const workspaceBodyClassName = [
    'workspace-body',
    view === 'conversation' && !rightPanelOpen ? 'secretary-home' : '',
  ].filter(Boolean).join(' ')
  const homeLayoutStyle = view === 'conversation' && !rightPanelOpen
    ? ({
        '--home-routines-width': `${homePaneWidths.routines}px`,
        '--home-tasks-width': `${homePaneWidths.tasks}px`,
      } as CSSProperties)
    : undefined
  const workspaceShellStyle = rightPanelOpen && browserPaneWidth !== undefined
    ? ({ '--browser-pane-width': `${browserPaneWidth}px` } as CSSProperties)
    : undefined

  const navItems: DockItem[] = [
    {
      icon: <Home size="1em" aria-hidden="true" />,
      label: t('navigation.home'),
      active: view === 'conversation',
      className: 'app-rail-button nav-home',
      onClick: () => navigateToLocation({ view: 'conversation' }),
    },
    {
      icon: <ListTodo size="1em" aria-hidden="true" />,
      label: t('navigation.tasks'),
      badge: needsYouCount > 0 ? <span className="task-nav-count">{needsYouCount}</span> : undefined,
      active: view === 'tasks' || view === 'task-detail',
      className: 'app-rail-button task-nav-button nav-tasks',
      onClick: () => navigateToLocation({ view: 'tasks' }),
    },
    {
      icon: <Plug size="1em" aria-hidden="true" />,
      label: t('navigation.plugins'),
      active: view === 'plugins',
      className: 'app-rail-button nav-plugins',
      onClick: () => navigateToLocation({ view: 'plugins' }),
    },
  ]

  return (
    <div className={appShellClassName}>
      <header className="app-topbar workspace-header">
        <div className="app-topbar-leading">
          <div className="app-topbar-nav-actions">
            <TooltipButton
              className="icon-button sidebar-visibility-toggle"
              label={sidebarCollapsed ? t('navigation.showSidebar') : t('navigation.hideSidebar')}
              aria-controls="app-sidebar"
              aria-expanded={!sidebarCollapsed}
              onClick={toggleSidebar}
            >
              {sidebarCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
            </TooltipButton>
            <TooltipButton
              className="icon-button history-back"
              label={t('navigation.back')}
              disabled={!canGoBack}
              onClick={() => moveNavigation(-1)}
            >
              <ArrowLeft size={16} />
            </TooltipButton>
            <TooltipButton
              className="icon-button history-forward"
              label={t('navigation.forward')}
              disabled={!canGoForward}
              onClick={() => moveNavigation(1)}
            >
              <ArrowRight size={16} />
            </TooltipButton>
          </div>
        </div>
        <Button className="secretary-search" type="button" data-tour="search" onClick={() => setCommandOpen(true)}>
          <Search size={15} aria-hidden="true" />
          <span>{t('secretary.search')}</span>
          <kbd>{commandKey} K</kbd>
        </Button>
        <div className="app-topbar-actions">
          <TooltipButton
            className={browserOpen ? 'icon-button secretary-action browser-toggle active' : 'icon-button secretary-action browser-toggle'}
            label={browserOpen ? t('browser.close') : t('browser.open')}
            aria-pressed={browserOpen}
            onClick={() => void toggleBrowser()}
          >
            <Globe2 size={19} />
          </TooltipButton>
          <div ref={accountAreaRef} className="app-topbar-account">
            <Button
              ref={accountTriggerRef}
              className="account-row icon-button"
              type="button"
              aria-label={t('navigation.account')}
              aria-controls="account-panel"
              aria-expanded={accountOpen}
              aria-haspopup="menu"
              onClick={() => setAccountOpen(!accountOpen)}
            >
              <span className="account-avatar">{userInitial(userName)}</span>
            </Button>
            <div
              id="account-panel"
              className={accountOpen ? 'account-popover open' : 'account-popover'}
              role="menu"
              aria-label={t('sidebar.accountMenu')}
              aria-hidden={!accountOpen}
              inert={!accountOpen}
            >
              <Button className="account-menu-item" type="button" role="menuitem" onClick={replayHomeTour}>
                <Sparkles size={14} /><span>{t('homeTour.replay')}</span>
              </Button>
              <Button className="account-menu-item" type="button" role="menuitem" onClick={() => { setAccountOpen(false); navigateToLocation({ view: 'settings' }) }}>
                <Settings2 size={14} /><span>{t('sidebar.settings')}</span><ChevronRight className="account-menu-chevron" size={13} />
              </Button>
              <LanguagePicker />
            </div>
          </div>
        </div>
      </header>

      <aside id="app-sidebar" className="app-rail" data-tour="navigation" aria-label={t('navigation.label')}>
        <nav className="app-rail-nav" aria-label={t('navigation.label')}>
          <Dock
            ariaLabel={t('navigation.label')}
            accentColor="var(--accent)"
            autoHide={false}
            badgeColor="var(--accent)"
            baseItemSize={42}
            bounce
            distance={150}
            gap={12}
            items={navItems}
            magnification={64}
            panelHeight={54}
            position="left"
            theme={dockTheme}
          />
        </nav>

      </aside>

      <div
        ref={workspaceShellRef}
        className={workspaceShellClassName}
        data-testid="workspace-shell"
        data-resizing={resizingBrowserPane}
        style={workspaceShellStyle}
      >
        <main className="workspace">
        <div className={workspaceBodyClassName} style={homeLayoutStyle}>
          {view === 'plugins' ? (
            <PluginsPage onTrySkill={trySkill} />
          ) : view === 'settings' ? (
            <SettingsPage
              snapshot={snapshot}
              onSnapshot={setSnapshot}
              {...(settingsSection === undefined ? {} : { initialSection: settingsSection })}
            />
          ) : view === 'tasks' ? (
            <TaskCenter
              tasks={workTasks}
              approvals={taskCenterApprovals}
              loading={tasksLoading}
              error={taskError}
              onOpenTask={openTask}
              onRefresh={() => void refreshTasks()}
              onError={setTaskError}
            />
          ) : view === 'task-detail' ? (
            (() => {
              const selectedTask = tasks.find((task) => task.id === selectedTaskId)
              return selectedTask === undefined ? (
                <div className="task-detail-page task-detail-empty">
                  <strong>{t('tasks.emptyTitle')}</strong>
                  <Button type="button" className="task-detail-back" onClick={() => navigateToLocation({ view: 'tasks' })}>
                    {t('tasks.back')}
                  </Button>
                </div>
              ) : (
                <TaskDetailPage
                  task={selectedTask}
                  onBack={() => navigateToLocation({ view: 'tasks' })}
                />
              )
            })()
          ) : (
            <>
              {!rightPanelOpen && (
                <div className="today-home-column" data-tour="routines">
                  <TodayPanel
                    routines={routines}
                    totalCount={routineTotal + routineMessages.length}
                    hasMore={routineHasMore}
                    loadingMore={routineLoadingMore}
                    userName={userName}
                    onAcknowledgeRoutine={acknowledgeRoutine}
                    onConnectSources={() => navigateToLocation({ view: 'plugins' })}
                    onLoadMore={() => void loadRoutinePage()}
                    onOpenRoutine={openRoutine}
                    onRefresh={() => void refreshTasks()}
                  />
                </div>
              )}
              <div className="conversation-view">
              <section
                ref={listRef}
                onScroll={syncConversationFades}
                className={conversationIdle ? 'conversation-surface empty-conversation' : 'conversation-surface chat-surface'}
              >
                {conversationIdle ? (
                  <div className="secretary-empty-state">
                    <span className="secretary-presence" aria-hidden="true">
                      <BarnMark size={48} />
                    </span>
                    <h1>{t('conversation.heroTitle')}</h1>
                    <p>{t('conversation.heroSubtitle')}</p>
                  </div>
                ) : (
                  <MessageBubbleGroup className="message-list" spacing="default">
                    {renderEntries.map((entry) => {
                      if (entry.kind === 'task-result') {
                        const message = entry.message
                        const task = message.taskId === undefined
                          ? undefined
                          : tasks.find((candidate) => candidate.id === message.taskId)
                        return (
                          <article className="task-result-notice" data-message-key={message.key} key={message.key}>
                            <span className="task-result-label">
                              {t('tasks.taskResultFor', { title: task?.title ?? t('tasks.title') })}
                            </span>
                            <MessageBubble
                              aria-label={t('conversation.barnMessage')}
                              align="start"
                              className="chat-message assistant task-result-message"
                              role="article"
                              variant="ghost"
                            >
                              <ConversationParts parts={message.parts} role="assistant" keyPrefix={message.key} />
                              {message.resultCard !== undefined && (
                                <AssistantResult
                                  card={message.resultCard}
                                  onOpenLink={(url) => void openResultLink(url)}
                                  onOpenFile={(path) => void openArtifact(path)}
                                  onRevealFile={(path) => void revealArtifact(path)}
                                  {...(task === undefined ? {} : { onOpenTask: () => openTask(task) })}
                                />
                              )}
                              {message.fileChanges !== undefined && message.fileChanges.length > 0 && (
                                <div className="task-result-changes">
                                  <ChangedFilesCard files={message.fileChanges} />
                                </div>
                              )}
                            </MessageBubble>
                          </article>
                        )
                      }
                      const group = entry.group
                      if (group.kind === 'user') return renderUserMessage(group.message)
                      if (group.kind === 'proactive') {
                        return (
                          <div className="proactive-message" key={group.key}>
                            {renderAssistantMessage(group.message)}
                          </div>
                        )
                      }
                      return (
                        <ReplyGuideGroup
                          className="assistant-reply-group"
                          data-source-message-key={group.replies[0]?.sourceUser?.key}
                          guide="anchored"
                          key={group.key}
                        >
                          {group.replies.map((reply) => (
                            <div className="assistant-reply-segment" key={reply.message.key}>
                              {reply.quotedUser !== undefined && (
                                <span
                                  className="assistant-reply-quote"
                                  data-quoted-message-key={reply.quotedUser.key}
                                  title={replyQuotePreview(reply.quotedUser)}
                                >
                                  {replyQuotePreview(reply.quotedUser)}
                                </span>
                              )}
                              {renderAssistantMessage(reply.message)}
                            </div>
                          ))}
                        </ReplyGuideGroup>
                      )
                    })}
                    {(showMessageActivity || displayLiveParts.length > 0) && (
                      <div className="assistant-live-turn" key={messageActivity?.id ?? 'assistant-live'}>
                        {messageActivity !== undefined && showMessageActivity && (
                          <div
                            aria-label={t('conversation.barnMessage')}
                            className="assistant-live-activity"
                            role="article"
                          >
                            <PendingThinking
                              state={activityState}
                              label={activityLabel}
                              {...(activityDetail === undefined ? {} : { detail: activityDetail })}
                            />
                          </div>
                        )}
                        {displayLiveParts.length > 0 && (
                          <ReplyGuideGroup guide="anchored">
                            <MessageBubble
                              aria-label={t('conversation.barnMessage')}
                              className="chat-message assistant streaming live-turn"
                              role="article"
                              variant="ghost"
                            >
                              <ConversationParts
                                parts={displayLiveParts}
                                role="assistant"
                                keyPrefix="live"
                              />
                            </MessageBubble>
                          </ReplyGuideGroup>
                        )}
                      </div>
                    )}

                  </MessageBubbleGroup>
                )}
              </section>

              <span
                className="conversation-fade conversation-fade-top"
                data-visible={conversationFades.top}
                aria-hidden="true"
              />
              <span
                className="conversation-fade conversation-fade-bottom"
                data-visible={conversationFades.bottom}
                aria-hidden="true"
              />

              <div ref={composerDockRef} className="composer-dock" data-tour="composer">
                <ConversationTaskDock
                  tasks={conversationTasks}
                  progressByTask={taskProgress}
                  onOpenTask={openTask}
                />
                <ConversationApprovalDock
                  approvals={conversationApprovals}
                  busyApprovalId={busyApprovalId}
                  onResolve={(approval, decision) => void resolveTaskApproval(approval, decision)}
                />
                <PromptBar
                  addLabel={t('conversation.attach')}
                  ariaLabel={t('conversation.messageBarn')}
                  attachments={attachments}
                  background="var(--composer-bg)"
                  className="barn-prompt-bar"
                  color="var(--text)"
                  commands={promptBarCommands}
                  commandsLabel={t('conversation.skillCommands')}
                  accessMode={accessMode}
                  accessModeLabel={t('conversation.accessMode')}
                  accessModes={promptBarAccessModes}
                  accessModesLabel={t('conversation.accessModeMenu')}
                  accessModeScopeLabel={t('conversation.accessModeScope')}
                  defaultEffort={composerEffortLabel}
                  defaultModel={activeComposerModelKey}
                  disabled={modelSelectionBusy}
                  effortLabel={t('modelPicker.effort')}
                  efforts={composerEffortLabels}
                  getAttachmentLabel={(file) => attachmentDisplayName(file)}
                  menuBackground="var(--panel-raised)"
                  maxRows={5}
                  model={activeComposerModelKey}
                  models={composerModelOptions}
                  modelsLabel={t('modelPicker.chooseModel')}
                  onAttach={() => attachFiles()}
                  onDropFiles={(files) => void attachDroppedFiles(files)}
                  onAttachmentsChange={setAttachments}
                  onAccessModeChange={(mode) => void selectComposerAccessMode(mode)}
                  onEffortChange={(label) => void selectComposerEffort(label)}
                  onModelChange={(key) => void selectComposerModel(key)}
                  onSend={(text) => void sendPrompt(text)}
                  onValueChange={setInput}
                  placeholder={t('conversation.placeholder')}
                  radius={20}
                  sendLabel={t('conversation.sendMessage')}
                  sources={promptBarSources}
                  sourcesLabel={t('conversation.filesAndFolders')}
                  sparkColor="var(--accent)"
                  value={input}
                  width={700}
                />
              </div>
              </div>
            </>
          )}

          {view === 'conversation' && !rightPanelOpen && (
            <>
              <TaskRail
                tasks={workTasks}
                progressByTask={taskProgress}
                onOpenTask={openTask}
                onOpenTasks={() => navigateToLocation({ view: 'tasks' })}
              />
              <div
                className="home-pane-divider home-pane-divider-routines"
                role="separator"
                aria-orientation="vertical"
                aria-label={t('secretary.resizeRoutines')}
                aria-valuemin={HOME_PANE_LIMITS.routines.min}
                aria-valuemax={HOME_PANE_LIMITS.routines.max}
                aria-valuenow={homePaneWidths.routines}
                data-resizing={resizingHomePane === 'routines'}
                tabIndex={0}
                title={t('secretary.resizePane')}
                onPointerDown={(event) => beginHomePaneResize('routines', event)}
                onPointerMove={moveHomePaneResize}
                onPointerUp={finishHomePaneResize}
                onPointerCancel={finishHomePaneResize}
                onDoubleClick={() => resetHomePane('routines')}
                onKeyDown={(event) => nudgeHomePane('routines', event)}
              >
                <span className="home-pane-divider-line" aria-hidden="true" />
                <span className="home-pane-divider-grip" aria-hidden="true" />
                <span className="home-pane-divider-tooltip" aria-hidden="true">{t('secretary.resizePane')}</span>
              </div>
              <div
                className="home-pane-divider home-pane-divider-tasks"
                role="separator"
                aria-orientation="vertical"
                aria-label={t('secretary.resizeTasks')}
                aria-valuemin={HOME_PANE_LIMITS.tasks.min}
                aria-valuemax={HOME_PANE_LIMITS.tasks.max}
                aria-valuenow={homePaneWidths.tasks}
                data-resizing={resizingHomePane === 'tasks'}
                tabIndex={0}
                title={t('secretary.resizePane')}
                onPointerDown={(event) => beginHomePaneResize('tasks', event)}
                onPointerMove={moveHomePaneResize}
                onPointerUp={finishHomePaneResize}
                onPointerCancel={finishHomePaneResize}
                onDoubleClick={() => resetHomePane('tasks')}
                onKeyDown={(event) => nudgeHomePane('tasks', event)}
              >
                <span className="home-pane-divider-line" aria-hidden="true" />
                <span className="home-pane-divider-grip" aria-hidden="true" />
                <span className="home-pane-divider-tooltip" aria-hidden="true">{t('secretary.resizePane')}</span>
              </div>
            </>
          )}

        </div>
      </main>

      {browserApproval !== undefined && !browserOpen && (view !== 'conversation' || browserApproval.taskId === undefined) && (
        <aside className="background-browser-approval" role="alertdialog" aria-label="Browser action approval">
          <TaskApprovalCard
            approval={browserApproval}
            busy={busyApprovalId === browserApproval.id}
            onResolve={(decision) => void resolveBrowserApproval(decision)}
          />
        </aside>
      )}

      {browserOpen && !utilityOpen && (
        <BrowserPanel
          state={browserState}
          onBack={() => browserHistory('back')}
          onForward={() => browserHistory('forward')}
          onNavigate={navigateBrowser}
          onReload={reloadBrowser}
          onNewTab={newBrowserTab}
          onActivateTab={activateBrowserTab}
          onCloseTab={closeBrowserTab}
          onRevealDownload={revealBrowserDownload}
          onQuickAction={handleBrowserQuickAction}
          approval={browserApproval}
          onResolveApproval={resolveBrowserApproval}
        />
      )}
      {utilityOpen && (
        <UtilityPanel
          tabs={utilityTabs}
          activeTabId={activeUtilityTabId}
          workingDirectory={workingDirectory}
          browserHistory={browserState.history}
          onActivate={setActiveUtilityTabId}
          onCloseTab={closeUtilityTab}
          onAddTab={() => void openUtilityTab('empty')}
          onNavigate={navigateFromUtility}
          onQuickAction={handleBrowserQuickAction}
          onClose={() => setUtilityOpen(false)}
          onError={(message) => setError(message)}
        />
      )}
      {rightPanelOpen && (
        <div
          className="home-pane-divider browser-pane-divider"
          role="separator"
          aria-orientation="vertical"
          aria-label={t('secretary.resizeBrowser')}
          aria-valuemin={BROWSER_PANE_LIMITS.min}
          aria-valuemax={BROWSER_PANE_LIMITS.max}
          aria-valuenow={browserPaneWidth ?? DEFAULT_BROWSER_PANE_WIDTH}
          data-testid="browser-pane-divider"
          data-resizing={resizingBrowserPane}
          tabIndex={0}
          title={t('secretary.resizePane')}
          onPointerDown={beginBrowserPaneResize}
          onPointerMove={moveBrowserPaneResize}
          onPointerUp={finishBrowserPaneResize}
          onPointerCancel={finishBrowserPaneResize}
          onDoubleClick={resetBrowserPane}
          onKeyDown={nudgeBrowserPane}
        >
          <span className="home-pane-divider-line" aria-hidden="true" />
          <span className="home-pane-divider-grip" aria-hidden="true" />
          <span className="home-pane-divider-tooltip" aria-hidden="true">{t('secretary.resizePane')}</span>
        </div>
      )}
      </div>

      <CommandPalette
        open={commandOpen}
        tasks={workTasks}
        attachments={attachments}
        onClose={() => setCommandOpen(false)}
        onOpenTask={openTask}
        onOpenHome={() => navigateToLocation({ view: 'conversation' })}
        onOpenFile={(path) => void openArtifact(path)}
      />

      <AppToaster />
    </div>
  )
}

function upsertSession(current: SessionSummary[], session: SessionSummary): SessionSummary[] {
  const next = current.filter((item) => item.id !== session.id)
  return sortSessions([session, ...next])
}

function sortSessions(current: SessionSummary[]): SessionSummary[] {
  return current.toSorted((a, b) => {
    const archivedOrder = Number(a.archivedAt !== undefined) - Number(b.archivedAt !== undefined)
    if (archivedOrder !== 0) return archivedOrder
    const pinnedOrder = Number(b.pinned) - Number(a.pinned)
    if (pinnedOrder !== 0) return pinnedOrder
    return b.updatedAt.localeCompare(a.updatedAt)
  })
}

function upsertRouterRequest(current: RouterRequest[], request: RouterRequest): RouterRequest[] {
  return [...current.filter((item) => item.id !== request.id), request]
    .toSorted((left, right) => left.sequence - right.sequence)
}


function upsertTask(current: Task[], task: Task): Task[] {
  return [task, ...current.filter((item) => item.id !== task.id)]
}

function errorMessage(reason: unknown, t: ReturnType<typeof useTranslation>['t']): string {
  const translate = t as (key: string) => string
  return reason instanceof Error ? reason.message : translate('conversation.somethingWentWrong')
}

function formatFileSize(bytes: number): string {
  if (bytes < 1_024) return `${bytes} B`
  if (bytes < 1_024 * 1_024) return `${Math.round(bytes / 1_024)} KB`
  return `${Math.round(bytes / (1_024 * 1_024) * 10) / 10} MB`
}

function lastTextLineCenter(message: HTMLElement): number {
  const copy = message.querySelector<HTMLElement>('.message-copy')
  const target = copy ?? message
  const range = document.createRange()
  range.selectNodeContents(target)
  const lines = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0)
  const lastLine = lines.at(-1)
  if (lastLine !== undefined) return lastLine.top + lastLine.height / 2
  const rect = target.getBoundingClientRect()
  return rect.top + rect.height / 2
}

function mergeVisibleMessageSnapshots(current: VisibleMessage[], incoming: VisibleMessage[]): VisibleMessage[] {
  const merged = new Map(current.map((message) => [message.id, message]))
  for (const message of incoming) merged.set(message.id, message)
  return [...merged.values()].toSorted((left, right) => left.seq - right.seq)
}

function upsertVisibleMessage(current: VisibleMessage[], message: VisibleMessage): VisibleMessage[] {
  return [...current.filter((item) => item.id !== message.id), message].toSorted((left, right) => left.seq - right.seq)
}
