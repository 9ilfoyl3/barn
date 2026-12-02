import type { TaskStatus } from '../../shared/models'
import { AnimatedStatusIcon, type AnimatedStatusIconName } from './AnimatedStatusIcon'

export function TaskStatusAnimation({ status, size = 16 }: { status: TaskStatus; size?: number }) {
  const name: AnimatedStatusIconName = status === 'running'
    ? 'loading'
    : status === 'completed'
      ? 'checkCircle'
      : status === 'failed' || status === 'cancelled'
        ? 'alertCircle'
        : 'clock'
  return (
    <AnimatedStatusIcon
      animateOnMount={status === 'completed'}
      name={name}
      size={size}
      {...(status === 'running' ? {} : { active: true })}
    />
  )
}
