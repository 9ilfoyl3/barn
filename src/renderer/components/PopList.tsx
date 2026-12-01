import { AnimatePresence, motion, useInView, useReducedMotion } from 'motion/react'
import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import './PopList.css'

type PopDirection = 'above' | 'below'
type ScrollDirection = 'up' | 'down'

export interface PopListProps {
  children: ReactNode
  /** Scroll container used to decide which direction revealed cards pop from. */
  scrollRoot?: RefObject<HTMLElement | null>
}

const ScrollDirectionContext = createContext<ScrollDirection>('down')

/**
 * Presence layer for lists whose item markup must keep its existing layout.
 * AnimatePresence owns insertion/removal while PopListItem owns only motion.
 */
export function PopList({ children, scrollRoot }: PopListProps) {
  const scrollDirection = useScrollDirection(scrollRoot)

  return (
    <ScrollDirectionContext.Provider value={scrollDirection}>
      <AnimatePresence initial={false} mode="popLayout">
        {children}
      </AnimatePresence>
    </ScrollDirectionContext.Provider>
  )
}

export interface PopListItemProps {
  children: ReactNode
  className?: string
  /** Edge the item enters from when it is inserted while already visible. */
  enterFrom?: PopDirection
  /** Edge the item retreats toward when it leaves the list. */
  exitTo?: PopDirection
}

const POP_OFFSET = 12
const POP_HIDDEN = { opacity: 0, scale: 0.8 }
const POP_VISIBLE = { opacity: 1, scale: 1, y: 0 }
const POP_SPRING = {
  type: 'spring' as const,
  stiffness: 440,
  damping: 28,
  mass: 0.72,
  opacity: { duration: 0.18, ease: [0.22, 1, 0.36, 1] as const },
}
const POP_HIDE = { duration: 0.16, ease: [0.4, 0, 1, 1] as const }
const POP_EXIT = { duration: 0.22, ease: [0.4, 0, 1, 1] as const }

/**
 * Wraps one existing list item. The wrapper is intentionally layout-neutral:
 * grid/flex gap, sizing, and the card's own styles remain on the original DOM.
 */
export const PopListItem = forwardRef<HTMLDivElement, PopListItemProps>(function PopListItem(
  { children, className, enterFrom = 'below', exitTo = 'above' },
  forwardedRef,
) {
  const elementRef = useRef<HTMLDivElement>(null)
  const reduceMotion = useReducedMotion()
  const scrollDirection = useContext(ScrollDirectionContext)
  // Reveal as soon as any sliver is visible: a card that is only partly in the
  // scroll viewport must still render (clipped) instead of leaving a blank gap.
  const inView = useInView(elementRef, { amount: 'some' })
  const setRef = useCallback((node: HTMLDivElement | null) => {
    elementRef.current = node
    if (typeof forwardedRef === 'function') forwardedRef(node)
    else if (forwardedRef !== null) forwardedRef.current = node
  }, [forwardedRef])
  const hiddenY = scrollDirection === 'up' ? -POP_OFFSET : POP_OFFSET
  const reveal = reduceMotion
    ? { opacity: 1, transition: { duration: 0.12 } }
    : inView
      ? { ...POP_VISIBLE, transition: POP_SPRING }
      : { ...POP_HIDDEN, y: hiddenY, transition: POP_HIDE }
  const initial = {
    ...POP_HIDDEN,
    y: enterFrom === 'above' ? -POP_OFFSET : POP_OFFSET,
  }
  const exit = {
    ...POP_HIDDEN,
    y: exitTo === 'above' ? -POP_OFFSET : POP_OFFSET,
    transition: reduceMotion ? { duration: 0.12 } : POP_EXIT,
  }

  return (
    <motion.div
      ref={setRef}
      animate={reveal}
      className={className === undefined ? 'pop-list-item' : `pop-list-item ${className}`}
      exit={exit}
      initial={reduceMotion ? false : initial}
      layout="position"
      transition={reduceMotion
        ? { duration: 0.12 }
        : { type: 'spring', stiffness: 460, damping: 34, mass: 0.8 }}
    >
      {children}
    </motion.div>
  )
})

function useScrollDirection(root: RefObject<HTMLElement | null> | undefined): ScrollDirection {
  const [direction, setDirection] = useState<ScrollDirection>('down')

  useEffect(() => {
    const element = root?.current
    if (element === null || element === undefined) return
    let lastTop = element.scrollTop
    let frame = 0
    const update = (): void => {
      frame = 0
      const nextTop = element.scrollTop
      if (Math.abs(nextTop - lastTop) < 1) return
      setDirection(nextTop > lastTop ? 'down' : 'up')
      lastTop = nextTop
    }
    const onScroll = (): void => {
      if (frame !== 0) return
      frame = window.requestAnimationFrame(update)
    }
    element.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      element.removeEventListener('scroll', onScroll)
      if (frame !== 0) window.cancelAnimationFrame(frame)
    }
  }, [root])

  return direction
}
