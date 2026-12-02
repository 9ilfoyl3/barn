import { useEffect, useState } from 'react'
import type { TFunction } from 'i18next'
import type { TaskProgressSnapshot } from '../shared/models'

type Translate = TFunction

const TICK_MS = 1_000
const ELAPSED_VISIBLE_AFTER_MS = 5_000

export function useProgressClock(active: boolean): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!active) return undefined
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), TICK_MS)
    return () => window.clearInterval(timer)
  }, [active])
  return now
}

export function taskProgressLabel(t: Translate, progress: TaskProgressSnapshot | undefined): string | undefined {
  if (progress === undefined) return undefined
  switch (progress.phase) {
    case 'queued': return t('conversation.taskPhaseQueued')
    case 'starting': return t('conversation.taskPhaseStarting')
    case 'thinking': return t('conversation.taskPhaseThinking')
    case 'tool': return toolProgressLabel(t, progress.toolName)
    case 'responding': return t('conversation.taskPhaseResponding')
    case 'waiting': return t('conversation.taskPhaseWaiting')
    case 'finishing': return t('conversation.taskPhaseFinishing')
    case 'completed': return t('conversation.taskPhaseCompleted')
    case 'failed': return t('conversation.taskPhaseFailed')
    case 'cancelled': return t('conversation.taskPhaseCancelled')
  }
}

export function taskElapsedLabel(
  t: Translate,
  progress: TaskProgressSnapshot | undefined,
  now: number,
): string | undefined {
  if (progress?.startedAt === undefined) return undefined
  const startedAt = Date.parse(progress.startedAt)
  if (Number.isNaN(startedAt)) return undefined
  const elapsed = Math.max(0, now - startedAt)
  if (elapsed < ELAPSED_VISIBLE_AFTER_MS) return undefined
  const seconds = Math.floor(elapsed / 1_000)
  return seconds < 60
    ? t('conversation.taskElapsedSeconds', { seconds })
    : t('conversation.taskElapsedMinutes', { minutes: Math.floor(seconds / 60) })
}

function toolProgressLabel(t: Translate, toolName: string | undefined): string {
  const name = toolName?.toLowerCase() ?? ''
  if (/browser/.test(name)) return t('conversation.taskPhaseBrowser')
  if (/read|write|edit|file|folder|directory/.test(name)) return t('conversation.taskPhaseFiles')
  if (/terminal|shell|exec|process|command/.test(name)) return t('conversation.taskPhaseTerminal')
  if (/connector|email|mail|calendar/.test(name)) return t('conversation.taskPhaseConnector')
  if (/memory/.test(name)) return t('conversation.taskPhaseMemory')
  if (/skill/.test(name)) return t('conversation.taskPhaseSkill')
  return t('conversation.taskPhaseWorking')
}
