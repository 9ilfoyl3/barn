import { ChevronDown } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Task, TaskProgressSnapshot } from '../shared/models'
import { AnimatedStatusIcon } from './components/AnimatedStatusIcon'
import { ActionSwapRollText } from './components/beui/components/motion/action-swap-roll'
import { EASE_OUT, SPRING_LAYOUT, SPRING_SWAP } from './components/beui/lib/ease'
import { cn } from './components/beui/lib/utils'
import { taskElapsedLabel, taskProgressLabel, useProgressClock } from './task-progress'

const DOCK_COLLAPSED_KEY = 'barn.conversation-task-dock.collapsed'
const MAX_HEIGHT = 248

type TodoStatus = 'pending' | 'in-progress' | 'completed' | 'cancelled' | 'attention'

export interface ConversationTaskDockProps {
  tasks: Task[]
  progressByTask: Record<string, TaskProgressSnapshot | undefined>
  onOpenTask: (task: Task) => void
}

/**
 * A BeUI-inspired agent plan for the Tasks created in this conversation.
 * Task rows remain the navigation surface; beUI supplies the disclosure,
 * morphing status marks, completion count and list motion.
 */
export function ConversationTaskDock({ tasks, progressByTask, onOpenTask }: ConversationTaskDockProps) {
  const { t } = useTranslation()
  const reduce = useReducedMotion() ?? false
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const viewportRef = useRef<HTMLDivElement>(null)
  const previousComplete = useRef(false)
  const completed = tasks.filter((task) => task.status === 'completed').length
  const allComplete = tasks.length > 0 && completed === tasks.length
  const active = tasks.some((task) => task.status === 'running' || task.status === 'queued')
  const now = useProgressClock(active)
  const visibleTasks = useMemo(() => tasks, [tasks])

  useEffect(() => {
    const wasComplete = previousComplete.current
    if (!wasComplete && allComplete) setCollapsed(true)
    else if (wasComplete && !allComplete) setCollapsed(false)
    previousComplete.current = allComplete
  }, [allComplete])

  useEffect(() => {
    try {
      window.localStorage.setItem(DOCK_COLLAPSED_KEY, collapsed ? '1' : '0')
    } catch {
      // The fold remains session-local when storage is unavailable.
    }
  }, [collapsed])

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (!viewport || collapsed || visibleTasks.length === 0) return
    const frame = requestAnimationFrame(() => {
      if (viewport.scrollHeight <= viewport.clientHeight) return
      viewport.scrollTo({ top: viewport.scrollHeight, behavior: reduce ? 'auto' : 'smooth' })
    })
    return () => cancelAnimationFrame(frame)
  }, [collapsed, reduce, visibleTasks.length])

  if (visibleTasks.length === 0) return null

  return (
    <section
      aria-label={t('conversation.taskDockLabel')}
      className="conversation-task-dock beui-task-todo"
      data-collapsed={collapsed ? 'true' : 'false'}
    >
      <button
        aria-expanded={!collapsed}
        className="beui-task-todo-heading"
        type="button"
        onClick={() => setCollapsed((value) => !value)}
      >
        <span className="beui-task-todo-heading-icon" aria-hidden="true">
          {allComplete ? (
            <AnimatedStatusIcon name="checkCircle" size={20} active animateOnMount />
          ) : (
            <AnimatedStatusIcon name="activity" size={20} />
          )}
        </span>
        <h3>{t('conversation.taskDockTitle')}</h3>
        <span className="beui-task-todo-count" data-complete={allComplete ? 'true' : 'false'}>
          <span className="visually-hidden">
            {t('conversation.taskDockProgress', { completed, total: visibleTasks.length })}
          </span>
          <span aria-hidden="true" className="beui-task-todo-count-value">
            <ActionSwapRollText value={String(completed)}>{String(completed)}</ActionSwapRollText>
            <span>/</span>
            <span>{visibleTasks.length}</span>
          </span>
        </span>
        <motion.span
          aria-hidden="true"
          animate={{ rotate: collapsed ? 0 : 180 }}
          className="beui-task-todo-chevron"
          transition={reduce ? { duration: 0 } : SPRING_SWAP}
        >
          <ChevronDown size={14} />
        </motion.span>
      </button>

      <AnimatePresence initial={false} mode="popLayout">
        {!collapsed && (
          <motion.div
            key="task-list"
            animate={{ height: 'auto', opacity: 1 }}
            className="beui-task-todo-list-shell"
            exit={{ height: 0, opacity: 0 }}
            initial={{ height: 0, opacity: 0 }}
            transition={reduce
              ? { duration: 0 }
              : {
                  height: { duration: 0.24, ease: EASE_OUT },
                  opacity: { duration: 0.18, ease: EASE_OUT },
                }}
          >
            <div ref={viewportRef} className="beui-task-todo-viewport" style={{ maxHeight: MAX_HEIGHT }}>
              <ol aria-live="polite" className="beui-task-todo-list">
                <AnimatePresence initial={false} mode="popLayout">
                  {visibleTasks.map((task) => {
                    const progress = progressByTask[task.id]
                    const progressLabel = taskProgressLabel(t, progress)
                    const elapsed = task.status === 'running' || task.status === 'queued'
                      ? taskElapsedLabel(t, progress, now)
                      : undefined
                    const detail = [progressLabel ?? t(`tasks.status.${task.status}`), elapsed]
                      .filter((value): value is string => value !== undefined && value.length > 0)
                      .join(' · ')
                    const status = todoStatus(task)
                    return (
                      <motion.li
                        animate={{ opacity: 1, y: 0 }}
                        className="beui-task-todo-item"
                        exit={reduce ? { opacity: 0 } : { opacity: 0, y: -3 }}
                        initial={reduce ? { opacity: 1 } : { opacity: 0, y: 6 }}
                        key={task.id}
                        layout="position"
                        transition={reduce
                          ? { duration: 0 }
                          : {
                              opacity: { duration: 0.18, ease: EASE_OUT },
                              y: SPRING_LAYOUT,
                              layout: SPRING_LAYOUT,
                            }}
                      >
                        <button
                          className="beui-task-todo-row"
                          data-status={status}
                          type="button"
                          onClick={() => onOpenTask(task)}
                        >
                          <TodoStatusMark progress={todoProgress(task, progress)} status={status} />
                          <span className="visually-hidden">{todoStatusLabel(t as (key: string) => string, status)}: </span>
                          <span className="beui-task-todo-title">
                            <span className="beui-task-todo-title-text">{task.title}</span>
                            <motion.span
                              aria-hidden="true"
                              animate={{
                                opacity: status === 'completed' ? 1 : 0,
                                scaleX: status === 'completed' ? 1 : 0,
                              }}
                              className="beui-task-todo-strike"
                              initial={false}
                              transition={reduce
                                ? { duration: 0 }
                                : { duration: 0.28, ease: EASE_OUT, delay: 0.06 }}
                            />
                          </span>
                          {detail.length > 0 && <span className="beui-task-todo-detail">{detail}</span>}
                        </button>
                      </motion.li>
                    )
                  })}
                </AnimatePresence>
              </ol>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  )
}

function TodoStatusMark({ status, progress }: { status: TodoStatus; progress: number | undefined }) {
  const reduce = useReducedMotion() ?? false
  const normalized = progress === undefined ? 0.68 : Math.min(100, Math.max(0, progress)) / 100
  return (
    <motion.svg
      aria-hidden="true"
      className={cn('beui-task-todo-status', `beui-task-todo-status-${status}`)}
      initial={false}
      viewBox="0 0 24 24"
    >
      <motion.circle
        animate={{ fillOpacity: status === 'completed' ? 0.08 : 0 }}
        cx="12"
        cy="12"
        fill="currentColor"
        initial={false}
        r="9"
        stroke="currentColor"
        strokeDasharray={status === 'pending' ? '2 3' : undefined}
        strokeLinecap="round"
        strokeWidth="1.5"
        transition={reduce ? { duration: 0 } : { duration: 0.18, ease: EASE_OUT }}
      />
      <motion.circle
        animate={{
          opacity: status === 'in-progress' ? 1 : 0,
          pathLength: status === 'in-progress' ? normalized : 0,
          rotate: status === 'in-progress' && progress === undefined && !reduce ? 360 : -90,
        }}
        cx="12"
        cy="12"
        fill="none"
        initial={false}
        pathLength="1"
        r="9"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="2"
        style={{ transformOrigin: '12px 12px' }}
        transition={status === 'in-progress' && progress === undefined && !reduce
          ? { rotate: { duration: 1.1, repeat: Infinity, ease: 'linear' } }
          : reduce ? { duration: 0 } : SPRING_LAYOUT}
      />
      <motion.path
        animate={{ opacity: status === 'completed' ? 1 : 0, pathLength: status === 'completed' ? 1 : 0 }}
        d="M7.5 12.25 10.5 15.25 16.75 8.75"
        fill="none"
        initial={false}
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        transition={reduce ? { duration: 0 } : { duration: 0.24, ease: EASE_OUT }}
      />
      <motion.path
        animate={{ opacity: status === 'cancelled' ? 1 : 0, pathLength: status === 'cancelled' ? 1 : 0 }}
        d="M8.5 8.5 15.5 15.5M15.5 8.5 8.5 15.5"
        fill="none"
        initial={false}
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="2"
        transition={reduce ? { duration: 0 } : { duration: 0.2, ease: EASE_OUT }}
      />
      <motion.path
        animate={{ opacity: status === 'attention' ? 1 : 0, pathLength: status === 'attention' ? 1 : 0 }}
        d="M12 7.5v6M12 16.75v.1"
        fill="none"
        initial={false}
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="2"
        transition={reduce ? { duration: 0 } : { duration: 0.2, ease: EASE_OUT }}
      />
    </motion.svg>
  )
}

function todoStatus(task: Task): TodoStatus {
  if (task.status === 'completed') return 'completed'
  if (task.status === 'cancelled') return 'cancelled'
  if (task.status === 'failed' || task.status === 'waiting') return 'attention'
  if (task.status === 'running') return 'in-progress'
  return 'pending'
}

function todoProgress(task: Task, progress: TaskProgressSnapshot | undefined): number | undefined {
  if (task.status === 'completed') return 100
  if (task.status === 'failed' || task.status === 'cancelled') return 100
  switch (progress?.phase) {
    case 'queued': return 0
    case 'starting': return 16
    case 'thinking': return 34
    case 'tool': return 58
    case 'responding': return 82
    case 'waiting': return 68
    case 'finishing': return 92
    case 'completed': return 100
    case 'failed':
    case 'cancelled': return 100
    default: return task.status === 'running' ? undefined : 0
  }
}

function todoStatusLabel(t: (key: string) => string, status: TodoStatus): string {
  switch (status) {
    case 'pending': return t('conversation.taskTodoStatus.pending')
    case 'in-progress': return t('conversation.taskTodoStatus.in-progress')
    case 'completed': return t('conversation.taskTodoStatus.completed')
    case 'cancelled': return t('conversation.taskTodoStatus.cancelled')
    case 'attention': return t('conversation.taskTodoStatus.attention')
  }
}

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(DOCK_COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}
