import { ArrowUpRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Task, TaskProgressSnapshot, VisibleTaskRef } from '../shared/models'
import { TiltCard } from './components/beui/components/motion/tilt-card'
import { TaskStatusAnimation } from './components/TaskStatusAnimation'
import { taskElapsedLabel, taskProgressLabel, useProgressClock } from './task-progress'

export interface ConversationTaskCardProps {
  refValue: VisibleTaskRef
  task?: Task | undefined
  progress?: TaskProgressSnapshot | undefined
  onOpen: (task: Task) => void
}

export function ConversationTaskCard({ refValue, task, progress, onOpen }: ConversationTaskCardProps) {
  const { t } = useTranslation()
  const active = task?.status === 'running' || task?.status === 'queued'
  const now = useProgressClock(active)
  const title = task?.title ?? refValue.title ?? t('tasks.title')
  const statusLabel = task === undefined ? t('conversation.taskPhaseQueued') : t(`tasks.status.${task.status}`)
  const progressLabel = taskProgressLabel(t, progress)
  const elapsed = active ? taskElapsedLabel(t, progress, now) : undefined
  const detail = [progressLabel ?? statusLabel, elapsed].filter(Boolean).join(' · ')

  return (
    <TiltCard max={8} className="conversation-task-tilt rounded-[13px]">
      <button
        className={`conversation-task-card conversation-task-card-${task?.status ?? 'queued'}`}
        type="button"
        disabled={task === undefined}
        onClick={() => task !== undefined && onOpen(task)}
      >
        <span className="conversation-task-card-icon" aria-hidden="true">
          <TaskStatusAnimation status={task?.status ?? 'queued'} size={17} />
        </span>
        <span className="conversation-task-card-copy">
          <strong>{title}</strong>
          <span>{detail}</span>
        </span>
        <span className="conversation-task-card-meta">
          <span>{t('conversation.taskCardLabel')}</span>
          <ArrowUpRight size={13} aria-hidden="true" />
        </span>
      </button>
    </TiltCard>
  )
}
