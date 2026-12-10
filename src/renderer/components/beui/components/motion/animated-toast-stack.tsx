'use client'

import { AnimatePresence, motion, type PanInfo, useReducedMotion } from 'motion/react'
import {
  type CSSProperties,
  type ReactNode,
  type Ref,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { EASE_OUT } from '@/components/beui/lib/ease'
import { cn } from '@/components/beui/lib/utils'
import { ToastBody } from './animated-toast-stack/toast-body'
import type {
  AnimatedToast,
  ToastClassNames,
  ToastPosition,
  ToastStatus,
} from './animated-toast-stack/types'
import { useContentSize } from './animated-toast-stack/use-content-size'

export type {
  AnimatedToast,
  AnimatedToastAction,
  ToastClassNames,
  ToastInput,
  ToastPosition,
  ToastStatus,
  UseAnimatedToastStackOptions,
} from './animated-toast-stack/types'
export { useAnimatedToastStack } from './animated-toast-stack/use-animated-toast-stack'

export const animatedToastStackMessages = {
  dismiss: 'Dismiss toast',
  region: 'Notifications',
  more: '{count} more',
}

export type AnimatedToastStackMessages = typeof animatedToastStackMessages

export interface AnimatedToastStackProps {
  toasts: AnimatedToast[]
  onDismiss?: ((id: string) => void) | undefined
  position?: ToastPosition | undefined
  placement?: 'static' | 'fixed' | 'absolute' | undefined
  fixed?: boolean
  portal?: boolean | undefined
  portalRoot?: Element | null | undefined
  maxVisible?: number
  offset?: number
  className?: string | undefined
  classNames?: ToastClassNames | undefined
  icons?: Partial<Record<ToastStatus, ReactNode>> | undefined
  renderToast?: ((toast: AnimatedToast) => ReactNode) | undefined
  labels?: Partial<AnimatedToastStackMessages> | undefined
  onPause?: (() => void) | undefined
  onResume?: (() => void) | undefined
}

const DOT = 40
const RADIUS = 20
const STACK_WIDTH = 'min(22rem, calc(100vw - 2rem))'
const CARD = 'w-[22rem] max-w-[calc(100vw-2rem)]'
const STACK_ID = 'barn-notification-stack'
const COLLAPSE_DELAY = 120
const ISLAND_SPRING = { type: 'spring', duration: 0.45, bounce: 0.08 } as const
const FOLD = { duration: 0.25, ease: EASE_OUT } as const
const FADE = { duration: 0.12, ease: EASE_OUT } as const
const CONTENT_IN = {
  default: ISLAND_SPRING,
  opacity: { duration: 0.18, delay: 0.05, ease: EASE_OUT },
  filter: { duration: 0.22, delay: 0.05, ease: EASE_OUT },
} as const
const CONTENT_OUT = { duration: 0.1, ease: EASE_OUT } as const
const SWIPE_DISTANCE = 72
const SWIPE_SPEED = 520

const PIN_CLASS: Record<ToastPosition, string> = {
  'top-left': 'items-start justify-start',
  'top-center': 'items-start justify-center',
  'top-right': 'items-start justify-end',
  'bottom-left': 'items-end justify-start',
  'bottom-center': 'items-end justify-center',
  'bottom-right': 'items-end justify-end',
}

const swiped = (info: PanInfo) =>
  Math.abs(info.offset.x) > SWIPE_DISTANCE || Math.abs(info.velocity.x) > SWIPE_SPEED

function fillTemplate(template: string, count: number): string {
  return template.replace(/\{count\}/g, String(count))
}

function layerPositionStyle(
  placement: 'static' | 'fixed' | 'absolute',
  position: ToastPosition,
  offset: number,
): CSSProperties | undefined {
  if (placement === 'static') return undefined
  const common = {
    position: placement,
    zIndex: 200,
    width: STACK_WIDTH,
    height: 'max-content',
  } satisfies CSSProperties
  const centered = {
    left: '50%',
    transform: 'translateX(-50%)',
  } satisfies CSSProperties

  switch (position) {
    case 'top-left':
      return { ...common, left: offset, top: offset }
    case 'top-center':
      return { ...common, ...centered, top: offset }
    case 'top-right':
      return { ...common, right: offset, top: offset }
    case 'bottom-left':
      return { ...common, bottom: offset, left: offset }
    case 'bottom-center':
      return { ...common, ...centered, bottom: offset }
    case 'bottom-right':
      return { ...common, bottom: offset, right: offset }
  }
}

export function AnimatedToastStack({
  toasts,
  onDismiss,
  position = 'bottom-right',
  placement,
  fixed = false,
  portal,
  portalRoot,
  maxVisible = 4,
  offset = 16,
  className,
  classNames,
  icons,
  renderToast,
  labels,
  onPause,
  onResume,
}: AnimatedToastStackProps) {
  const [portalTarget, setPortalTarget] = useState<Element | null>(null)
  const visible = toasts.slice(-maxVisible)
  const resolvedPlacement = placement ?? (fixed ? 'fixed' : 'static')
  const shouldPortal = portal ?? resolvedPlacement === 'fixed'
  const resolvedLabels = { ...animatedToastStackMessages, ...labels }
  const positionStyle = layerPositionStyle(resolvedPlacement, position, offset)

  useEffect(() => {
    setPortalTarget(shouldPortal ? (portalRoot ?? document.body) : null)
  }, [portalRoot, shouldPortal])

  const layer = (
    <div
      id={STACK_ID}
      data-barn-toast-layer=""
      data-position={position}
      style={positionStyle}
      className={cn(
        'pointer-events-none flex font-sans',
        position.endsWith('center') && 'justify-center',
        position.endsWith('right') && 'justify-end',
        classNames?.root,
        className,
      )}
    >
      <div className="sr-only" aria-live="polite" aria-atomic="false">
        {toasts.map((toast) => (
          <p key={toast.id}>
            {toast.title}
            {toast.description ? '. ' : null}
            {toast.description}
          </p>
        ))}
      </div>
      <AnimatePresence>
        {visible.length > 0 ? (
          <Island
            key="island"
            toasts={visible}
            position={position}
            onDismiss={onDismiss}
            classNames={classNames}
            icons={icons}
            renderToast={renderToast}
            labels={{
              dismiss: resolvedLabels.dismiss,
              region: resolvedLabels.region,
              more: (count) => fillTemplate(resolvedLabels.more, count),
            }}
            onPause={onPause}
            onResume={onResume}
          />
        ) : null}
      </AnimatePresence>
    </div>
  )

  if (shouldPortal && !portalTarget) return null
  if (shouldPortal && portalTarget) return createPortal(layer, portalTarget)
  return layer
}

function Island({
  toasts,
  position,
  onDismiss,
  classNames,
  icons,
  renderToast,
  labels,
  onPause,
  onResume,
}: {
  toasts: AnimatedToast[]
  position: ToastPosition
  onDismiss?: ((id: string) => void) | undefined
  classNames?: ToastClassNames | undefined
  icons?: Partial<Record<ToastStatus, ReactNode>> | undefined
  renderToast?: ((toast: AnimatedToast) => ReactNode) | undefined
  labels: { dismiss: string; region: string; more: (count: number) => string }
  onPause?: (() => void) | undefined
  onResume?: (() => void) | undefined
}) {
  const reduce = useReducedMotion() ?? false
  const [sizer, size] = useContentSize<HTMLDivElement>()
  const shellRef = useRef<HTMLElement>(null)
  const newest = toasts.at(-1)
  if (!newest) return null
  const others = toasts.length - 1
  const fromBottom = position.startsWith('bottom')
  const edge = fromBottom ? 1 : -1
  const compact = !newest.description && !newest.action && !renderToast
  const canSwipe = newest.dismissible !== false && Boolean(onDismiss)
  const [hovered, setHoveredState] = useState(false)
  const [focused, setFocused] = useState(false)
  const [tapped, setTapped] = useState(false)
  const open = hovered || focused || tapped
  const collapseTimer = useRef<number | null>(null)
  const [flung, setFlung] = useState<-1 | 0 | 1>(0)
  const setHovered = (next: boolean) => {
    setHoveredState(next)
    if (!next) setTapped(false)
  }

  const latest = useRef({ onPause, onResume })
  useLayoutEffect(() => {
    latest.current = { onPause, onResume }
  })
  useEffect(() => {
    if (open) latest.current.onPause?.()
    else latest.current.onResume?.()
  }, [open])
  useEffect(
    () => () => {
      if (collapseTimer.current) window.clearTimeout(collapseTimer.current)
      latest.current.onResume?.()
    },
    [],
  )

  useEffect(() => {
    if (!tapped) return
    const onDown = (event: PointerEvent) => {
      if (!shellRef.current?.contains(event.target as Node)) setTapped(false)
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [tapped])

  const ordered = fromBottom ? toasts : toasts.toReversed()
  const rowTransition = reduce ? FADE : CONTENT_IN
  const shellTransition = reduce
    ? { width: { duration: 0 }, height: { duration: 0 }, default: { duration: 0.15, ease: EASE_OUT } }
    : {
        default: ISLAND_SPRING,
        opacity: { duration: 0.18, ease: EASE_OUT },
        filter: { duration: 0.24, ease: EASE_OUT },
      }
  const anchorX = position.endsWith('right') ? 'right' : 'left'
  const anchorY = fromBottom ? 'bottom' : 'top'
  const origin = `${anchorY} ${position.endsWith('center') ? 'center' : anchorX}`

  return (
    <motion.section
      ref={shellRef}
      aria-label={labels.region}
      tabIndex={0}
      initial={reduce ? { opacity: 0 } : { opacity: 0, width: DOT, height: DOT, y: 16 * edge, filter: 'blur(6px)' }}
      animate={{
        opacity: 1,
        x: 0,
        y: 0,
        filter: 'blur(0px)',
        ...(size ? { width: size.width, height: size.height } : {}),
      }}
      exit={
        reduce
          ? { opacity: 0, transition: FADE }
          : flung
            ? { opacity: 0, x: flung * 160, filter: 'blur(4px)', transition: FOLD }
            : { opacity: 0, width: DOT, height: DOT, y: 10 * edge, filter: 'blur(6px)', transition: FOLD }
      }
      transition={shellTransition}
      drag={!open && canSwipe ? 'x' : false}
      dragConstraints={{ left: 0, right: 0 }}
      dragElastic={0.2}
      onDragEnd={(_, info) => {
        if (!canSwipe || !swiped(info)) return
        if (toasts.length === 1) setFlung(info.offset.x < 0 ? -1 : 1)
        onDismiss?.(newest.id)
      }}
      onTap={(event) => {
        const pointer = (event as PointerEvent).pointerType
        if (pointer !== 'touch' && pointer !== 'pen') return
        const target = event.target instanceof Element ? event.target : null
        if (target?.closest('button')) return
        setTapped((current) => !current)
      }}
      onPointerEnter={(event) => {
        if (event.pointerType === 'touch') return
        if (collapseTimer.current) window.clearTimeout(collapseTimer.current)
        setHovered(true)
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'touch') return
        if (collapseTimer.current) window.clearTimeout(collapseTimer.current)
        collapseTimer.current = window.setTimeout(() => setHovered(false), COLLAPSE_DELAY)
      }}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false)
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        setHovered(false)
        setTapped(false)
        ;(document.activeElement as HTMLElement | null)?.blur()
      }}
      data-position={position}
      style={{ borderRadius: RADIUS }}
      className={cn(
        'pointer-events-auto relative flex touch-pan-y overflow-hidden bg-card text-foreground shadow-[0_8px_24px_-8px_rgb(0_0_0/0.16)] ring-1 ring-border outline-none',
        'focus-visible:ring-2 focus-visible:ring-ring',
        PIN_CLASS[position],
        classNames?.surface,
      )}
    >
      <div ref={sizer} className="w-max shrink-0">
        <AnimatePresence mode="popLayout" initial={false} anchorX={anchorX} anchorY={anchorY}>
          {open || !compact ? (
            <Slot key="stack" fromBottom={fromBottom} origin={origin} reduce={reduce} className={CARD}>
              <ol className="relative divide-y divide-border">
                <AnimatePresence initial={false} mode="popLayout" anchorY={anchorY}>
                  {(open ? ordered : [newest]).map((toast) => (
                    <Row
                      key={toast.id}
                      toast={toast}
                      others={open ? 0 : others}
                      swipe={open}
                      onDismiss={onDismiss}
                      classNames={classNames}
                      icons={icons}
                      renderToast={renderToast}
                      labels={labels}
                      reduce={reduce}
                      transition={rowTransition}
                    />
                  ))}
                </AnimatePresence>
              </ol>
            </Slot>
          ) : (
            <Slot key={`${newest.id}-pill`} fromBottom={fromBottom} origin={origin} reduce={reduce}>
              <ToastBody
                toast={newest}
                compact
                others={others}
                onDismiss={onDismiss}
                dismissLabel={labels.dismiss}
                moreLabel={labels.more(others)}
                classNames={classNames}
                icons={icons}
                renderToast={renderToast}
                reduce={reduce}
              />
            </Slot>
          )}
        </AnimatePresence>
      </div>
    </motion.section>
  )
}

function Slot({
  ref,
  fromBottom,
  origin,
  reduce,
  className,
  children,
}: {
  ref?: Ref<HTMLDivElement>
  fromBottom: boolean
  origin: string
  reduce: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <motion.div
      ref={ref}
      initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: fromBottom ? 4 : -4, filter: 'blur(4px)' }}
      animate={reduce ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0, filter: 'blur(0px)' }}
      exit={reduce ? { opacity: 0, transition: FADE } : { opacity: 0, scale: 0.97, transition: CONTENT_OUT }}
      transition={reduce ? FADE : CONTENT_IN}
      style={{ transformOrigin: origin }}
      className={className}
    >
      {children}
    </motion.div>
  )
}

function Row({
  ref,
  toast,
  others,
  swipe,
  onDismiss,
  classNames,
  icons,
  renderToast,
  labels,
  reduce,
  transition,
}: {
  ref?: Ref<HTMLLIElement>
  toast: AnimatedToast
  others: number
  swipe: boolean
  onDismiss?: ((id: string) => void) | undefined
  classNames?: ToastClassNames | undefined
  icons?: Partial<Record<ToastStatus, ReactNode>> | undefined
  renderToast?: ((toast: AnimatedToast) => ReactNode) | undefined
  labels: { dismiss: string; more: (count: number) => string }
  reduce: boolean
  transition: object
}) {
  const [flung, setFlung] = useState<-1 | 0 | 1>(0)
  const canSwipe = swipe && toast.dismissible !== false && Boolean(onDismiss)
  return (
    <motion.li
      ref={ref}
      layout="position"
      initial={reduce ? { opacity: 0 } : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, x: 0, y: 0 }}
      exit={
        reduce || !flung
          ? { opacity: 0, transition: FADE }
          : { opacity: 0, x: flung * 160, transition: FOLD }
      }
      transition={transition}
      drag={canSwipe ? 'x' : false}
      dragConstraints={{ left: 0, right: 0 }}
      dragElastic={0.2}
      onDragEnd={(_, info) => {
        if (!canSwipe || !swiped(info)) return
        setFlung(info.offset.x < 0 ? -1 : 1)
        onDismiss?.(toast.id)
      }}
      className={cn('relative bg-card', classNames?.item)}
    >
      <ToastBody
        toast={toast}
        others={others}
        onDismiss={onDismiss}
        dismissLabel={labels.dismiss}
        moreLabel={labels.more(others)}
        classNames={classNames}
        icons={icons}
        renderToast={renderToast}
        reduce={reduce}
      />
    </motion.li>
  )
}
