/* Hallmark · dismissed F4 · the refresh control is a utility action, not a competing primary action */
import { RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { RoutineRecurrence } from '../shared/models'
import { AnimatedStatusIcon, animatedStatusIconDurationMs } from './components/AnimatedStatusIcon'
import { Button } from './components/Button'
import { Card } from './components/beui/components/motion/card'
import { PopList, PopListItem } from './components/PopList'
import { AppBrandIcon, brandKeyFor, type AppBrandKey } from './icons/BrandIcon'

export interface RoutineFeedItem {
  id: string
  title: string
  quote?: string
  recurrence?: RoutineRecurrence
  sourceLabel?: string
  provider?: string
  deliveredAt?: string
}

export interface TodayPanelProps {
  routines: RoutineFeedItem[]
  totalCount: number
  hasMore: boolean
  loadingMore: boolean
  userName: string
  onAcknowledgeRoutine: (routineId: string) => void
  onConnectSources: () => void
  onLoadMore: () => void
  onOpenRoutine: (routineId: string) => void
  onRefresh: () => void
}

const routineApps: readonly AppBrandKey[] = ['email', 'github', 'dingtalk', 'calendar']

const routineCardTones = ['accent', 'warning', 'green', 'link'] as const
const ROUTINE_ACKNOWLEDGE_DELAY_MS = animatedStatusIconDurationMs('checkCircle') + 120

export function TodayPanel({
  routines,
  totalCount,
  hasMore,
  loadingMore,
  userName,
  onAcknowledgeRoutine,
  onConnectSources,
  onLoadMore,
  onOpenRoutine,
  onRefresh,
}: TodayPanelProps) {
  const { t } = useTranslation()
  const [confirmingRoutineIds, setConfirmingRoutineIds] = useState<Set<string>>(() => new Set())
  const acknowledgementTimers = useRef(new Map<string, number>())
  const routineListRef = useRef<HTMLDivElement>(null)
  const [scrollFades, setScrollFades] = useState({ top: false, bottom: false })
  const hour = new Date().getHours()
  const greeting = hour < 12
    ? t('secretary.goodMorning', { name: userName })
    : hour < 18
      ? t('secretary.goodAfternoon', { name: userName })
      : t('secretary.goodEvening', { name: userName })
  const orderedRoutines = routines.toSorted((left, right) => (
    (right.deliveredAt ?? '').localeCompare(left.deliveredAt ?? '')
  ))

  const updateScrollFades = useCallback((): void => {
    const element = routineListRef.current
    if (element === null) return
    const next = {
      top: element.scrollTop > 2,
      bottom: element.scrollHeight - element.scrollTop - element.clientHeight > 2,
    }
    setScrollFades((current) => current.top === next.top && current.bottom === next.bottom ? current : next)
  }, [])

  useLayoutEffect(() => {
    const element = routineListRef.current
    if (element === null) {
      setScrollFades((current) => current.top || current.bottom ? { top: false, bottom: false } : current)
      return
    }
    updateScrollFades()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(updateScrollFades)
    observer?.observe(element)
    for (const child of element.children) {
      if (child instanceof HTMLElement) observer?.observe(child)
    }
    return () => observer?.disconnect()
  }, [orderedRoutines.length, updateScrollFades])

  useEffect(() => () => {
    for (const timer of acknowledgementTimers.current.values()) window.clearTimeout(timer)
    acknowledgementTimers.current.clear()
  }, [])

  useEffect(() => {
    if (!hasMore || loadingMore) return
    const element = routineListRef.current
    if (element !== null && element.scrollHeight <= element.clientHeight + 2) onLoadMore()
  }, [hasMore, loadingMore, onLoadMore, orderedRoutines.length])

  function handleRoutineScroll(): void {
    updateScrollFades()
    if (!hasMore || loadingMore) return
    const element = routineListRef.current
    if (element !== null && element.scrollHeight - element.scrollTop - element.clientHeight < 240) {
      onLoadMore()
    }
  }

  function confirmRoutine(routineId: string): void {
    if (acknowledgementTimers.current.has(routineId)) return
    setConfirmingRoutineIds((current) => new Set(current).add(routineId))
    const reducedMotion = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const timer = window.setTimeout(() => {
      onAcknowledgeRoutine(routineId)
      setConfirmingRoutineIds((current) => {
        const next = new Set(current)
        next.delete(routineId)
        return next
      })
      acknowledgementTimers.current.delete(routineId)
    }, reducedMotion ? 180 : ROUTINE_ACKNOWLEDGE_DELAY_MS)
    acknowledgementTimers.current.set(routineId, timer)
  }

  return (
    <section className="today-panel routine-home-panel" aria-labelledby="today-routines-title">
      <header className="routines-header">
        <h1 id="today-routines-title">{greeting}</h1>
        <div className="routines-subheader">
          <p>{t('secretary.routineCount', { count: totalCount })}</p>
          <Button type="button" aria-label={t('secretary.refreshRoutines')} title={t('secretary.refreshRoutines')} onClick={onRefresh}>
            <RefreshCw size={15} aria-hidden="true" />
          </Button>
        </div>
      </header>

      <div className="today-panel-body routine-home-body">
        {orderedRoutines.length === 0 ? (
          <div className="routine-empty-state routine-home-empty">
            <div className="routine-app-stack" aria-hidden="true">
              {routineApps.map((brand) => (
                <span className="routine-app-token" data-brand={brand} key={brand}>
                  <AppBrandIcon brand={brand} size={16} />
                </span>
              ))}
            </div>
            <strong>{t('secretary.routinesEmptyTitle')}</strong>
            <p>{t('secretary.routinesEmptyDescription')}</p>
            <Button type="button" onClick={onConnectSources}>{t('secretary.connectApps')}</Button>
          </div>
        ) : (
          <div className="routine-card-list" ref={routineListRef} onScroll={handleRoutineScroll}>
            <PopList scrollRoot={routineListRef}>
              {orderedRoutines.map((routine, index) => {
                const tone = routineCardTones[index % routineCardTones.length]
                const brand = routineBrand(routine)
                const confirming = confirmingRoutineIds.has(routine.id)
                return (
                  <PopListItem
                    enterFrom={index === 0 ? 'above' : 'below'}
                    exitTo="above"
                    key={routine.id}
                  >
                    <Card className="routine-card" interactive role="article" size="compact">
                      <Button
                        className="routine-card-open"
                        type="button"
                        variant="ghost"
                        aria-label={t('secretary.openRoutine', { title: routine.title })}
                        onClick={() => onOpenRoutine(routine.id)}
                      />
                      <span className="routine-card-heading">
                        <strong className="routine-card-title">{routine.title}</strong>
                      </span>
                      {routine.quote !== undefined && (
                        <span className="routine-card-quote">{routine.quote}</span>
                      )}
                      <span className="routine-card-tags">
                        {routine.recurrence !== undefined && routine.recurrence !== 'none' && (
                          <span className={`routine-card-tag routine-card-tag-${tone}`}>
                            <i aria-hidden="true" />
                            {routineRecurrenceLabel(routine, t)}
                          </span>
                        )}
                        <span className="routine-card-source">
                          <span className="routine-card-app-mark" data-brand={brand}>
                            <AppBrandIcon brand={brand} size={17} />
                          </span>
                          {routine.sourceLabel ?? t('secretary.routineProvider')}
                        </span>
                      </span>
                      <Button
                        className={`routine-card-acknowledge${confirming ? ' is-confirming' : ''}`}
                        type="button"
                        aria-label={t('secretary.acknowledgeRoutine', { title: routine.title })}
                        aria-busy={confirming}
                        aria-disabled={confirming}
                        title={t('secretary.acknowledgeRoutine', { title: routine.title })}
                        onClick={() => confirmRoutine(routine.id)}
                      >
                        <AnimatedStatusIcon name="checkCircle" size={16} active={confirming} />
                      </Button>
                    </Card>
                  </PopListItem>
                )
              })}
            </PopList>
            {loadingMore && <div className="routine-list-footer">{t('secretary.loadingMoreRoutines')}</div>}
            {!loadingMore && !hasMore && routines.length > 0 && (
              <div className="routine-list-footer">{t('secretary.allRoutinesLoaded')}</div>
            )}
          </div>
        )}
        {orderedRoutines.length > 0 && (
          <>
            <span className="routine-fade routine-fade-top" data-visible={scrollFades.top} aria-hidden="true" />
            <span className="routine-fade routine-fade-bottom" data-visible={scrollFades.bottom} aria-hidden="true" />
          </>
        )}
      </div>
    </section>
  )
}

function routineBrand(routine: RoutineFeedItem): AppBrandKey {
  const brand = brandKeyFor(routine.provider ?? routine.sourceLabel)
  return brand === 'unknown' ? 'barn' : brand
}

function routineRecurrenceLabel(
  routine: RoutineFeedItem,
  t: ReturnType<typeof useTranslation>['t'],
): string {
  const translate = t as (key: string) => string
  if (routine.recurrence === 'daily') return translate('secretary.recurrenceDaily')
  if (routine.recurrence === 'weekdays') return translate('secretary.recurrenceWeekdays')
  if (routine.recurrence === 'weekly') return translate('secretary.recurrenceWeekly')
  return translate('secretary.routineDelivered')
}
