import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import {
  ArrowLeft,
  CalendarClock,
  Check,
  Circle,
  CircleAlert,
  CircleX,
  Clock3,
  Folder,
  Link2,
  Monitor,
  Paperclip,
  Plus,
  Repeat2,
  Sparkles,
} from 'lucide-react'
import { Attachment01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { AttachmentDescriptor, SessionLiveEvent, Task } from '../shared/models'
import { attachmentDisplayName } from '../shared/attachments'
import { AnimatedStatusIcon } from './components/AnimatedStatusIcon'
import PromptBar from './components/PromptBar'
import { AssistantResult } from './AssistantResult'
import { ConversationParts, PendingThinking } from './ConversationParts'
import { MessageBubble, MessageBubbleGroup } from '@/components/beui/components/agents/message-bubble'
import { ReplyGuideGroup } from './ReplyGuideGroup'
import { useErrorToast } from './notifications'
import {
  applyLiveEvent,
  groupConversationMessages,
  messagesFromEvents,
  type ChatMessage,
  type ConversationPart,
} from './conversation'
import './task-detail.css'
import { Button } from './components/Button'
import { BarnMark } from './icons/BarnMark'

const TASK_TAG_VALUES = ['work', 'reminder', 'important', 'followUp'] as const
type TaskTagValue = typeof TASK_TAG_VALUES[number]
const TASK_TAG_STORAGE_PREFIX = 'barn.task-detail.tags.'

export function TaskDetailPage({
  task,
  onBack,
}: {
  task: Task
  onBack: () => void
}) {
  const { t, i18n } = useTranslation()
  const locale = i18n.language === 'zh-CN' ? 'zh-CN' : 'en'
  const [activeSessionId, setActiveSessionId] = useState(task.sessionId)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [optimisticMessages, setOptimisticMessages] = useState<ChatMessage[]>([])
  const [liveParts, setLiveParts] = useState<ConversationPart[]>([])
  const [liveActorRole, setLiveActorRole] = useState<'router' | 'worker'>('worker')
  const [refreshKey, setRefreshKey] = useState(0)
  const [input, setInput] = useState('')
  const [attachments, setAttachments] = useState<AttachmentDescriptor[]>([])
  const [pending, setPending] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [loading, setLoading] = useState(task.sessionId !== undefined)
  const [error, setError] = useState<string>()
  const [statusBusy, setStatusBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [tagMenuOpen, setTagMenuOpen] = useState(false)
  const [tagMenuSide, setTagMenuSide] = useState<'left' | 'right'>('left')
  const [tags, setTags] = useState<TaskTagValue[]>(() => readTaskTags(task.id))
  useErrorToast(error)
  const threadRef = useRef<HTMLDivElement>(null)
  const sessionTaskRef = useRef(task.id)
  const sessionPromiseRef = useRef<Promise<string> | null>(null)
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const tagMenuRef = useRef<HTMLDivElement>(null)

  sessionTaskRef.current = task.id

  useEffect(() => {
    setActiveSessionId(task.sessionId)
    setMessages([])
    setOptimisticMessages([])
    setLiveParts([])
    setLiveActorRole('worker')
    setRefreshKey(0)
    setInput('')
    setAttachments([])
    setPending(false)
    setStopping(false)
    setLoading(task.sessionId !== undefined)
    setError(undefined)
    setStatusBusy(false)
    setTagMenuOpen(false)
    setTagMenuSide('left')
    setTags(readTaskTags(task.id))
    sessionPromiseRef.current = null
  }, [task.id, task.sessionId])

  useEffect(() => {
    const sessionId = activeSessionId
    if (sessionId === undefined) return
    let cancelled = false
    setLoading(true)
    void loadMessages(sessionId, cancelled)
    const unsubscribe = window.barn.sessions.onEvent((event) => handleSessionEvent(event))
    return () => {
      cancelled = true
      unsubscribe()
    }

    async function loadMessages(activeId: string, isCancelled: boolean): Promise<void> {
      try {
        const events = await window.barn.sessions.getEvents(activeId)
        if (isCancelled) return
        const projectedBase = messagesFromEvents(events)
        const hasActorRoles = projectedBase.some((message) => message.actorRole !== undefined)
        const projected = projectedBase.map((message, index): ChatMessage => {
          if (message.role === 'assistant') {
            return { ...message, actorRole: message.actorRole ?? 'worker' }
          }
          if (index > 0 || hasActorRoles) return message
          return {
            ...message,
            role: 'assistant',
            actorRole: 'router',
            ...(task.visiblePrompt === undefined
              ? {}
              : { parts: [{ type: 'text' as const, text: task.visiblePrompt }] }),
          }
        })
        setMessages(projected)
        setOptimisticMessages((current) => current.filter((optimistic) => (
          !projected.some((message) => (
            message.role === 'user' && messageText(message).trim() === messageText(optimistic).trim()
          ))
        )))
        setError(undefined)
      } catch (reason) {
        if (!isCancelled) setError(errorMessage(reason))
      } finally {
        if (!isCancelled) setLoading(false)
      }
    }

    function handleSessionEvent(event: SessionLiveEvent): void {
      if (event.type === 'session.updated') {
        if (event.session.id !== sessionId) return
        setPending(event.session.status === 'running')
        if (event.session.status !== 'running') {
          setStopping(false)
          void loadMessages(sessionId, false)
        }
        return
      }
      if (event.sessionId !== sessionId) return
      if (event.type === 'assistant.delta' || event.type === 'assistant.thinking' || event.type === 'tool.started' || event.type === 'tool.finished') {
        if (event.actorRole !== undefined) setLiveActorRole(event.actorRole)
        setLiveParts((current) => applyLiveEvent(current, event))
        return
      }
      if (event.type === 'run.status') {
        if (event.actorRole !== undefined) setLiveActorRole(event.actorRole)
        setPending(event.status === 'running')
        if (event.status !== 'running') {
          setStopping(false)
          setLiveParts([])
          void loadMessages(sessionId, false)
          if (event.status === 'failed') setError(event.error ?? t('conversation.runFailed'))
        }
      }
    }
  }, [activeSessionId, task.id, task.visiblePrompt, t, refreshKey])

  useLayoutEffect(() => {
    const thread = threadRef.current
    if (thread === null) return
    thread.scrollTop = thread.scrollHeight
  }, [messages, optimisticMessages, liveParts, pending, error])

  useEffect(() => {
    if (!tagMenuOpen) return
    const close = (event: PointerEvent): void => {
      if (event.target instanceof Node && tagMenuRef.current?.contains(event.target) === true) return
      setTagMenuOpen(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [tagMenuOpen])

  useEffect(() => () => {
    if (copiedTimerRef.current !== undefined) clearTimeout(copiedTimerRef.current)
  }, [])

  function toggleTagMenu(event: ReactMouseEvent<HTMLButtonElement>): void {
    if (tagMenuOpen) {
      setTagMenuOpen(false)
      return
    }
    const menuWidth = 158
    const gutter = 8
    const boundary = event.currentTarget.closest('.task-detail-properties-scroll')?.getBoundingClientRect()
    const control = event.currentTarget.getBoundingClientRect()
    if (boundary !== undefined && boundary.right - control.left < menuWidth + gutter) {
      setTagMenuSide('right')
    } else {
      setTagMenuSide('left')
    }
    setTagMenuOpen(true)
  }

  const initialMessages = messages.length > 0 ? messages : messagesFromTask(task)
  const displayMessages = [...initialMessages, ...optimisticMessages]
  const messageGroups = groupConversationMessages(displayMessages)
  const timestampValue = task.startedAt ?? task.createdAt
  const timestamp = new Date(timestampValue)
  const validTimestamp = !Number.isNaN(timestamp.getTime())
  const timeText = validTimestamp
    ? new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(timestamp)
    : ''
  const dateText = validTimestamp
    ? isSameLocalDay(timestamp, new Date())
      ? t('tasks.todayAt', { time: timeText })
      : new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(timestamp)
    : ''
  const platform = taskPlatformLabel()
  const statusLabel = t(`tasks.status.${task.status}`)
  const workingDirectory = task.workingDirectory

  async function ensureTaskSession(): Promise<string> {
    const known = activeSessionId ?? task.sessionId
    if (known !== undefined) return known
    if (sessionPromiseRef.current !== null) return sessionPromiseRef.current
    const taskId = task.id
    const promise = (async () => {
      const created = await window.barn.sessions.create()
      await window.barn.tasks.assignSession(taskId, created.id)
      if (sessionTaskRef.current === taskId) setActiveSessionId(created.id)
      return created.id
    })()
    sessionPromiseRef.current = promise
    try {
      return await promise
    } finally {
      if (sessionPromiseRef.current === promise) sessionPromiseRef.current = null
    }
  }

  async function sendPrompt(value: string): Promise<void> {
    const text = value.trim()
    if (text.length === 0 || pending) return
    const filesToSend = attachments
    const optimisticKey = `optimistic:${crypto.randomUUID()}`
    const optimistic: ChatMessage = {
      key: optimisticKey,
      role: 'user',
      parts: [{ type: 'text', text }],
      attachments: filesToSend,
      isError: false,
      createdAt: new Date().toISOString(),
    }
    setInput('')
    setAttachments([])
    setOptimisticMessages((current) => [...current, optimistic])
    setLiveActorRole('router')
    setPending(true)
    setError(undefined)
    try {
      const result = await window.barn.tasks.continueTask(task.id, text, filesToSend)
      if (result.task.sessionId !== undefined) setActiveSessionId(result.task.sessionId)
      if (result.delivery === 'router') {
        setPending(result.task.status === 'running' || result.task.status === 'queued')
        setLiveParts([])
        setLiveActorRole('worker')
        setRefreshKey((current) => current + 1)
      } else {
        setLiveActorRole('worker')
      }
    } catch (reason) {
      setOptimisticMessages((current) => current.filter((message) => message.key !== optimisticKey))
      setPending(false)
      setLiveActorRole('worker')
      setInput(text)
      setAttachments(filesToSend)
      setError(errorMessage(reason))
    }
  }

  async function attachFiles(): Promise<void> {
    try {
      const sessionId = await ensureTaskSession()
      const selected = await window.barn.sessions.attach(sessionId)
      setAttachments((current) => [...current, ...selected])
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  async function attachDroppedFiles(files: File[]): Promise<void> {
    try {
      const sessionId = await ensureTaskSession()
      const paths = files.map((file) => window.barn.sessions.pathForFile(file)).filter((path) => path.length > 0)
      if (paths.length === 0) return
      const selected = await window.barn.sessions.attachPaths(sessionId, paths)
      setAttachments((current) => [...current, ...selected])
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  async function cancelRun(): Promise<void> {
    if (!pending || stopping || activeSessionId === undefined) return
    setStopping(true)
    try {
      await window.barn.sessions.cancel(activeSessionId)
    } catch (reason) {
      setStopping(false)
      setError(errorMessage(reason))
    }
  }

  async function updateStatus(status: 'completed' | 'waiting'): Promise<void> {
    if (statusBusy) return
    setStatusBusy(true)
    setError(undefined)
    try {
      await window.barn.tasks.updateStatus(task.id, status === 'completed'
        ? { status }
        : { status, waitingReason: 'input', detail: t('tasks.awaitingReview') })
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setStatusBusy(false)
    }
  }

  async function copyTaskLink(): Promise<void> {
    try {
      await navigator.clipboard.writeText(task.id)
      setCopied(true)
      if (copiedTimerRef.current !== undefined) clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = setTimeout(() => setCopied(false), 1_600)
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  function toggleTag(tag: TaskTagValue): void {
    setTags((current) => {
      const next = current.includes(tag)
        ? current.filter((candidate) => candidate !== tag)
        : [...current, tag]
      persistTaskTags(task.id, next)
      return next
    })
  }

  async function openArtifact(path: string): Promise<void> {
    try {
      await window.barn.artifacts.open(path)
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  async function revealArtifact(path: string): Promise<void> {
    try {
      await window.barn.artifacts.reveal(path)
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  function renderUserMessage(message: ChatMessage) {
    return (
      <MessageBubble
        aria-label={t('conversation.userMessage')}
        align="end"
        className={`chat-message thread-message user${message.isError ? ' error' : ''}`}
        data-message-key={message.key}
        key={message.key}
        role="article"
        variant="ghost"
      >
        <ConversationParts parts={message.parts} role={message.role} keyPrefix={message.key} />
        {renderAttachments(message)}
      </MessageBubble>
    )
  }

  function renderAssistantMessage(message: ChatMessage) {
    const actorRole = message.actorRole ?? 'worker'
    return (
      <div
        className={`assistant-reply-segment task-detail-actor-turn task-detail-actor-${actorRole}`}
        data-actor-role={actorRole}
        key={message.key}
      >
        <span className="task-detail-actor-avatar" aria-hidden="true">
          <BarnMark size={12} />
        </span>
        <div className="task-detail-actor-copy">
          <span className="task-detail-actor-name">
            {actorRole === 'router' ? t('tasks.routerAgent') : t('tasks.workerAgent')}
          </span>
          <MessageBubble
            aria-label={actorRole === 'router' ? t('tasks.routerAgent') : t('tasks.workerAgent')}
            align="start"
            className={`chat-message thread-message assistant${message.isError ? ' error' : ''}`}
            data-message-key={message.key}
            role="article"
            variant="ghost"
          >
            <ConversationParts parts={message.parts} role={message.role} keyPrefix={message.key} />
            {message.resultCard !== undefined && (
              <AssistantResult
                card={message.resultCard}
                onOpenLink={() => undefined}
                onOpenFile={(path) => void openArtifact(path)}
                onRevealFile={(path) => void revealArtifact(path)}
              />
            )}
            {renderAttachments(message)}
          </MessageBubble>
        </div>
      </div>
    )
  }

  function renderLiveAssistant() {
    return (
      <div
        className={`assistant-reply-segment task-detail-actor-turn task-detail-actor-${liveActorRole}`}
        data-actor-role={liveActorRole}
        data-testid="task-live-assistant"
        key="task-live"
      >
        <span className="task-detail-actor-avatar" aria-hidden="true">
          <BarnMark size={12} />
        </span>
        <div className="task-detail-actor-copy">
          <span className="task-detail-actor-name">
            {liveActorRole === 'router' ? t('tasks.routerAgent') : t('tasks.workerAgent')}
          </span>
          {liveParts.length === 0 ? (
            <PendingThinking label={t('conversation.thinkingNow')} />
          ) : (
            <MessageBubble align="start" className="chat-message thread-message assistant" role="article" variant="ghost">
              <ConversationParts parts={liveParts} role="assistant" keyPrefix="task-live" />
            </MessageBubble>
          )}
        </div>
      </div>
    )
  }

  return (
    <section className="task-detail-page" aria-label={task.title}>
      <header className="task-detail-header">
        <Button
          className="task-detail-back"
          type="button"
          aria-label={t('tasks.back')}
          title={t('tasks.back')}
          onClick={onBack}
        >
          <ArrowLeft size={16} aria-hidden="true" />
        </Button>
        <div className="task-detail-title-row">
          <h1>{task.title}</h1>
          <Button
            className="task-detail-link"
            type="button"
            aria-label={copied ? t('tasks.linkCopied') : t('tasks.copyTaskLink')}
            title={copied ? t('tasks.linkCopied') : t('tasks.copyTaskLink')}
            onClick={() => void copyTaskLink()}
          >
            {copied
              ? <AnimatedStatusIcon name="check" size={13} animateOnMount />
              : <Link2 size={13} aria-hidden="true" />}
          </Button>
        </div>
      </header>

      <div className="task-detail-body">
        <section className="task-detail-conversation" aria-label={t('tasks.taskChat')}>
          <div ref={threadRef} className="task-detail-thread" role="log" aria-label={t('tasks.taskConversation')}>
            {dateText.length > 0 && <div className="task-detail-date">{dateText}</div>}
            {loading && (
              <div className="task-detail-loading" role="status">
                <AnimatedStatusIcon name="loading" size={15} />
                <span>{t('tasks.loadingDetails')}</span>
              </div>
            )}
            <MessageBubbleGroup className="message-list task-detail-message-list" spacing="default">
              {messageGroups.map((group, groupIndex) => {
                if (group.kind === 'user') return renderUserMessage(group.message)
                if (group.kind === 'proactive') {
                  return (
                    <div className="proactive-message" key={group.key}>
                      <ReplyGuideGroup guide="none">
                        {renderAssistantMessage(group.message)}
                      </ReplyGuideGroup>
                    </div>
                  )
                }
                const includeLive = (pending || liveParts.length > 0)
                  && groupIndex === messageGroups.length - 1
                const anchored = messageGroups[groupIndex - 1]?.kind === 'user'
                const assistantCount = group.replies.length + (includeLive ? 1 : 0)
                return (
                  <ReplyGuideGroup
                    guide={anchored ? 'anchored' : assistantCount > 1 ? 'straight' : 'none'}
                    key={group.key}
                  >
                    {group.replies.map((reply) => renderAssistantMessage(reply.message))}
                    {includeLive && renderLiveAssistant()}
                  </ReplyGuideGroup>
                )
              })}
              {(pending || liveParts.length > 0) && messageGroups.at(-1)?.kind !== 'assistant' && (
                <ReplyGuideGroup className="task-detail-live-run" guide="anchored">
                  {renderLiveAssistant()}
                </ReplyGuideGroup>
              )}
            </MessageBubbleGroup>
            {!loading && displayMessages.length === 0 && liveParts.length === 0 && !pending && (
              <div className="task-detail-thread-empty">
                <Sparkles size={18} aria-hidden="true" />
                <p>{t('tasks.chatEmpty')}</p>
              </div>
            )}
            <div className="task-detail-quick-actions" aria-label={t('tasks.taskActions')}>
              <Button
                className="task-detail-quick-action"
                type="button"
                disabled={statusBusy}
                onClick={() => void updateStatus('completed')}
              >
                <AnimatedStatusIcon name="checkCircle" size={14} animateOnMount />
                <span>{t('tasks.markComplete')}</span>
              </Button>
              <Button
                className="task-detail-quick-action"
                type="button"
                disabled={statusBusy}
                onClick={() => void updateStatus('waiting')}
              >
                <Clock3 size={14} aria-hidden="true" />
                <span>{t('tasks.markWaiting')}</span>
              </Button>
            </div>
          </div>

          <div className="task-detail-composer-dock">
            <PromptBar
              addLabel={t('conversation.attach')}
              ariaLabel={t('tasks.messageTaskAgent')}
              attachments={attachments}
              background="var(--composer-bg)"
              busy={pending}
              className="barn-prompt-bar task-detail-prompt-input"
              color="var(--text)"
              efforts={[]}
              getAttachmentLabel={(file) => attachmentDisplayName(file)}
              maxRows={4}
              menuBackground="var(--panel-raised)"
              models={[]}
              onAttach={() => attachFiles()}
              onDropFiles={(files) => void attachDroppedFiles(files)}
              onAttachmentsChange={setAttachments}
              onStop={() => void cancelRun()}
              onSend={(value) => void sendPrompt(value)}
              onValueChange={setInput}
              placeholder={t('tasks.chatPlaceholder')}
              radius={20}
              sendLabel={t('conversation.sendMessage')}
              sources={[{
                key: 'files',
                name: t('conversation.filesAndFolders'),
                description: t('conversation.addMenuTitle'),
                icon: Attachment01Icon,
                attach: true,
              }]}
              sourcesLabel={t('conversation.filesAndFolders')}
              sparkColor="var(--accent)"
              stopLabel={t('conversation.stopResponse')}
              value={input}
              width={700}
            />
          </div>
        </section>

        <aside className="task-detail-properties" aria-label={t('tasks.properties')}>
          <div className="task-detail-properties-scroll">
            <section className="task-detail-property-section">
              <h2>{t('tasks.properties')}</h2>
              <div className={`task-detail-property-row task-detail-property-status task-detail-property-status-${task.status}`}>
                <TaskStatusGlyph status={task.status} />
                <span>{statusLabel}</span>
              </div>
              <div className="task-detail-property-row">
                <span className={`task-detail-origin-avatar task-detail-origin-avatar-${task.origin}`} aria-hidden="true">
                  {task.origin === 'automation' ? <BarnMark size={12} /> : 'Y'}
                </span>
                <span>{task.origin === 'automation' ? t('secretary.automation') : t('secretary.you')}</span>
              </div>
              <div className="task-detail-property-row">
                <Monitor size={15} aria-hidden="true" />
                <span>{t('tasks.createdFrom', { platform })}</span>
              </div>
              {task.scheduledFor !== undefined && (
                <div className="task-detail-property-row">
                  <CalendarClock size={15} aria-hidden="true" />
                  <span>{t('tasks.scheduledFor', { date: formatScheduledDate(task.scheduledFor, locale) })}</span>
                </div>
              )}
              {task.recurrence !== undefined && task.recurrence !== 'none' && (
                <div className="task-detail-property-row">
                  <Repeat2 size={15} aria-hidden="true" />
                  <span>{t(`tasks.recurrence.${task.recurrence}`)}</span>
                </div>
              )}
              {workingDirectory !== undefined && (
                <div className="task-detail-property-row task-detail-property-path" title={workingDirectory}>
                  <Folder size={15} aria-hidden="true" />
                  <span>{workingDirectory}</span>
                </div>
              )}
            </section>

            <section className="task-detail-property-section">
              <h2>{t('tasks.tags')}</h2>
              <div className="task-detail-tags" ref={tagMenuRef}>
                {tags.map((tag) => (
                  <span className="task-detail-tag" key={tag}>
                    <span className={`task-detail-tag-dot task-detail-tag-dot-${tag}`} aria-hidden="true" />
                    {t(`tasks.tagPreset.${tag}`)}
                  </span>
                ))}
                <div className="task-detail-tag-control">
                  <Button
                    className={`task-detail-add-tag${tags.length === 0 ? ' is-labeled' : ''}`}
                    size="icon"
                    type="button"
                    variant="ghost"
                    aria-label={t('tasks.addTag')}
                    aria-expanded={tagMenuOpen}
                    onClick={toggleTagMenu}
                  >
                    <Plus size={13} aria-hidden="true" />
                    {tags.length === 0 && <span>{t('tasks.addTag')}</span>}
                  </Button>
                  {tagMenuOpen && (
                    <div
                      className="task-detail-tag-menu"
                      data-side={tagMenuSide}
                      role="menu"
                      aria-label={t('tasks.tags')}
                    >
                      {TASK_TAG_VALUES.map((tag) => {
                        const checked = tags.includes(tag)
                        return (
                          <Button
                            className="task-detail-tag-option"
                            size="sm"
                            type="button"
                            variant="ghost"
                            role="menuitemcheckbox"
                            aria-checked={checked}
                            key={tag}
                            onClick={() => toggleTag(tag)}
                          >
                            <span className={`task-detail-tag-dot task-detail-tag-dot-${tag}`} aria-hidden="true" />
                            <span>{t(`tasks.tagPreset.${tag}`)}</span>
                            {checked && <Check size={13} aria-hidden="true" />}
                          </Button>
                        )
                      })}
                    </div>
                  )}
                </div>
              </div>
            </section>
          </div>
        </aside>
      </div>
    </section>
  )
}

function TaskStatusGlyph({ status }: { status: Task['status'] }) {
  if (status === 'running' || status === 'queued') {
    return <AnimatedStatusIcon name="loading" size={15} />
  }
  if (status === 'completed') return <AnimatedStatusIcon name="checkCircle" size={15} active />
  if (status === 'failed') return <CircleX size={15} aria-hidden="true" />
  if (status === 'cancelled') return <CircleX size={15} aria-hidden="true" />
  if (status === 'waiting') return <CircleAlert size={15} aria-hidden="true" />
  return <Circle size={15} aria-hidden="true" />
}

function messagesFromTask(task: Task): ChatMessage[] {
  const prompt = task.visiblePrompt ?? task.prompt
  if (prompt === undefined || prompt.trim().length === 0) return []
  return [{
    key: `task-prompt:${task.id}`,
    role: 'assistant',
    actorRole: 'router',
    parts: [{ type: 'text', text: prompt }],
    attachments: task.attachments ?? [],
    isError: false,
    createdAt: task.createdAt,
  }]
}

function renderAttachments(message: ChatMessage) {
  if (message.attachments.length === 0) return null
  return (
    <div className={message.role === 'user' ? 'message-attachments' : 'task-detail-message-attachments'}>
      {message.attachments.map((file) => {
        const name = attachmentDisplayName(file)
        return (
          <span
            className="task-detail-message-attachment"
            key={`${message.key}:${file.path}`}
            title={name}
          >
            {file.kind === 'directory' ? <Folder size={11} /> : <Paperclip size={11} />}
            <span>{name}</span>
            {file.size > 0 && <small>{formatFileSize(file.size)}</small>}
          </span>
        )
      })}
    </div>
  )
}

function messageText(message: ChatMessage): string {
  return message.parts.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n')
}

function isSameLocalDay(left: Date, right: Date): boolean {
  return left.getFullYear() === right.getFullYear()
    && left.getMonth() === right.getMonth()
    && left.getDate() === right.getDate()
}

function formatScheduledDate(value: string, locale: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

function taskPlatformLabel(): string {
  if (window.barn.platform === 'darwin') return 'macOS'
  if (window.barn.platform === 'win32') return 'Windows'
  if (window.barn.platform === 'linux') return 'Linux'
  return window.barn.platform
}

function formatFileSize(size: number): string {
  if (size < 1_024) return `${size} B`
  if (size < 1_048_576) return `${Math.round(size / 1_024)} KB`
  return `${(size / 1_048_576).toFixed(1)} MB`
}

function readTaskTags(taskId: string): TaskTagValue[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(`${TASK_TAG_STORAGE_PREFIX}${taskId}`) ?? '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.filter((value): value is TaskTagValue => (
      typeof value === 'string' && TASK_TAG_VALUES.includes(value as TaskTagValue)
    ))
  } catch {
    return []
  }
}

function persistTaskTags(taskId: string, tags: TaskTagValue[]): void {
  try {
    window.localStorage.setItem(`${TASK_TAG_STORAGE_PREFIX}${taskId}`, JSON.stringify(tags))
  } catch {
    // Tags remain available for the current render if local persistence is unavailable.
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
