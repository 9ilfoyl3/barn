import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ApprovalRequest } from '../shared/models'
import { TaskApprovalCard } from './TaskApprovalCard'
import { EASE_OUT } from './components/beui/lib/ease'

const MAX_VISIBLE_APPROVALS = 3

export interface ConversationApprovalDockProps {
  approvals: ApprovalRequest[]
  busyApprovalId: string | undefined
  onResolve(approval: ApprovalRequest, decision: 'approved' | 'denied'): void
}

/**
 * Keeps pending approvals out of the chronological message stream. Multiple
 * approvals stay stacked as real beUI cards. Every card pops into its layer;
 * resolving the front card drops it away while the next card springs forward.
 */
export function ConversationApprovalDock({
  approvals,
  busyApprovalId,
  onResolve,
}: ConversationApprovalDockProps) {
  const { t } = useTranslation()
  const reduce = useReducedMotion() ?? false
  const orderedApprovals = useMemo(() => approvals.toSorted((left, right) => (
    left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id)
  )), [approvals])
  const visibleApprovals = useMemo(
    () => orderedApprovals.slice(0, MAX_VISIBLE_APPROVALS),
    [orderedApprovals],
  )
  const stackRef = useRef<HTMLDivElement>(null)
  const [frontHeight, setFrontHeight] = useState<number>()
  const frontApproval = visibleApprovals[0]
  const visibleLayers = Math.max(0, visibleApprovals.length - 1)
  const stackOffset = visibleLayers * 8

  useLayoutEffect(() => {
    if (frontApproval === undefined) return
    const node = stackRef.current?.querySelector<HTMLElement>(
      `[data-approval-stack-id="${frontApproval.id}"]`,
    )
    if (node === undefined || node === null) return
    const syncHeight = (): void => setFrontHeight(node.offsetHeight)
    syncHeight()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(syncHeight)
    observer.observe(node)
    return () => observer.disconnect()
  }, [frontApproval?.id])

  if (visibleApprovals.length === 0) return null

  return (
    <section
      aria-label={t('approvals.dockLabel')}
      className="conversation-approval-dock"
    >
      <div
        className="conversation-approval-stack"
        ref={stackRef}
        style={frontHeight === undefined ? undefined : { height: frontHeight + stackOffset + 2 }}
      >
        <AnimatePresence initial mode="wait">
          {visibleApprovals.map((approval, index) => (
            <motion.div
              className="conversation-approval-card-motion"
              data-approval-stack-id={approval.id}
              data-front={index === 0 ? 'true' : 'false'}
              key={approval.id}
              style={{
                zIndex: visibleApprovals.length - index,
                top: stackOffset + 2,
                ...(index === 0 || frontHeight === undefined ? {} : { height: frontHeight }),
              }}
              initial={reduce ? false : { opacity: 0, y: 12, scale: 0.94 }}
              animate={{ opacity: 1, y: -index * 8, scale: 1 - Math.min(index, 4) * 0.035 }}
              exit={reduce
                ? { opacity: 0 }
                : {
                    opacity: 0,
                    y: 24,
                    scale: 0.94,
                    transition: { duration: 0.18, ease: EASE_OUT },
                  }}
              transition={reduce
                ? { duration: 0 }
                : {
                    type: 'spring',
                    stiffness: 430,
                    damping: 31,
                    mass: 0.72,
                    delay: index * 0.025,
                  }}
            >
              <TaskApprovalCard
                approval={approval}
                busy={busyApprovalId === approval.id}
                onResolve={(decision) => onResolve(approval, decision)}
              />
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </section>
  )
}
