'use client'

import { AnimatePresence, motion } from 'motion/react'
import type { ReactNode } from 'react'
import { EASE_OUT } from '@/components/beui/lib/ease'
import { cn } from '@/components/beui/lib/utils'
import type { AnimatedToast, ToastClassNames, ToastStatus } from './types'

const STATUS_COLOR: Record<ToastStatus, string> = {
  neutral: 'text-muted-foreground',
  info: 'text-primary',
  loading: 'text-primary',
  success: 'text-emerald-600 dark:text-emerald-400',
  error: 'text-destructive',
}

const SWAP = { duration: 0.24, ease: EASE_OUT } as const

function Swap({
  id,
  reduce,
  className = 'block min-w-0',
  children,
}: {
  id: string
  reduce: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <AnimatePresence mode="popLayout" initial={false}>
      <motion.span
        key={id}
        initial={reduce ? { opacity: 0 } : { opacity: 0, y: 6, filter: 'blur(4px)' }}
        animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, filter: 'blur(0px)' }}
        exit={reduce ? { opacity: 0 } : { opacity: 0, y: -6, filter: 'blur(4px)' }}
        transition={SWAP}
        className={className}
      >
        {children}
      </motion.span>
    </AnimatePresence>
  )
}

export interface ToastBodyProps {
  toast: AnimatedToast
  compact?: boolean
  others?: number
  onDismiss?: ((id: string) => void) | undefined
  dismissLabel: string
  moreLabel: string
  classNames?: ToastClassNames | undefined
  icons?: Partial<Record<ToastStatus, ReactNode>> | undefined
  renderToast?: ((toast: AnimatedToast) => ReactNode) | undefined
  reduce: boolean
}

export function ToastBody({
  toast,
  compact = false,
  others = 0,
  onDismiss,
  dismissLabel,
  moreLabel,
  classNames,
  icons,
  renderToast,
  reduce,
}: ToastBodyProps) {
  if (renderToast) return <>{renderToast(toast)}</>

  const status = toast.status ?? 'neutral'
  const icon = icons?.[status] ?? toast.icon
  const canDismiss = toast.dismissible !== false && Boolean(onDismiss)
  const details = !compact && Boolean(toast.description || toast.action)

  const chip = (
    <span
      data-toast-status={status}
      className={cn(
        'relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-foreground/[0.06]',
        STATUS_COLOR[status],
        details && 'mt-0.5',
        classNames?.iconWrap,
      )}
    >
      <Swap id={status} reduce={reduce} className="flex items-center justify-center">
        <span className={cn('flex', status === 'loading' && 'animate-spin')}>{icon}</span>
      </Swap>
    </span>
  )

  const count =
    others > 0 ? (
      <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-foreground/[0.06] px-1.5 text-[11px] font-medium tabular-nums text-muted-foreground">
        <span aria-hidden="true">+{others}</span>
        <span className="sr-only">{moreLabel}</span>
      </span>
    ) : null

  if (compact) {
    return (
      <div className="flex min-h-10 items-center gap-2 py-1.5 pr-3 pl-1.5">
        {chip}
        <span
          className={cn(
            'relative min-w-0 max-w-[15rem] text-sm font-medium leading-5 text-foreground',
            classNames?.title,
          )}
        >
          <Swap id={`${status}-${String(toast.title)}`} reduce={reduce} className="line-clamp-2 min-w-0 break-words">
            {toast.title}
          </Swap>
        </span>
        {count}
      </div>
    )
  }

  return (
    <div className={cn('flex gap-3 p-3', details ? 'items-start' : 'items-center')}>
      {chip}
      <div className={cn('relative min-w-0 flex-1', classNames?.content)}>
        <div className="relative flex min-w-0 items-start gap-1.5">
          <Swap id={`${status}-${String(toast.title)}`} reduce={reduce}>
            <span className={cn('line-clamp-2 break-words text-sm font-medium leading-5 text-foreground', classNames?.title)}>
              {toast.title}
            </span>
          </Swap>
          {count}
        </div>
        {toast.description ? (
          <div className="relative">
            <Swap id={`${status}-${String(toast.description)}`} reduce={reduce}>
              <span className={cn('mt-0.5 line-clamp-2 block text-xs leading-4 text-muted-foreground', classNames?.description)}>
                {toast.description}
              </span>
            </Swap>
          </div>
        ) : null}
        {toast.action ? (
          <button
            type="button"
            onClick={() => toast.action?.onClick(toast)}
            className={cn(
              'mt-2 inline-flex h-7 items-center rounded-full bg-foreground/[0.06] px-3 text-xs font-medium text-foreground transition-colors hover:bg-foreground/[0.1]',
              classNames?.action,
            )}
          >
            {toast.action.label}
          </button>
        ) : null}
      </div>
      {canDismiss ? (
        <button
          type="button"
          onClick={() => onDismiss?.(toast.id)}
          aria-label={dismissLabel}
          className={cn(
            'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground',
            classNames?.close,
          )}
        >
          <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
            <path d="m4.5 4.5 7 7m0-7-7 7" />
          </svg>
        </button>
      ) : null}
    </div>
  )
}
