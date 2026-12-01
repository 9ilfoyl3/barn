import { driver, type Driver } from 'driver.js'
import type { TFunction } from 'i18next'

export const HOME_TOUR_PENDING_STORAGE_KEY = 'barn.home-tour-pending'
export const HOME_TOUR_COMPLETED_STORAGE_KEY = 'barn.home-tour-completed'

function readStorageFlag(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === 'true'
  } catch {
    return false
  }
}

function writeStorageFlag(key: string, value: boolean): void {
  try {
    if (value) {
      window.localStorage.setItem(key, 'true')
    } else {
      window.localStorage.removeItem(key)
    }
  } catch {
    // Tour persistence is best-effort; the current session still behaves correctly.
  }
}

export function requestHomeTour(): void {
  writeStorageFlag(HOME_TOUR_COMPLETED_STORAGE_KEY, false)
  writeStorageFlag(HOME_TOUR_PENDING_STORAGE_KEY, true)
}

export function readPendingHomeTour(): boolean {
  return readStorageFlag(HOME_TOUR_PENDING_STORAGE_KEY)
    && !readStorageFlag(HOME_TOUR_COMPLETED_STORAGE_KEY)
}

export function completeHomeTour(): void {
  writeStorageFlag(HOME_TOUR_PENDING_STORAGE_KEY, false)
  writeStorageFlag(HOME_TOUR_COMPLETED_STORAGE_KEY, true)
}

interface HomeTourOptions {
  t: TFunction
  onFinished: () => void
}

export function createHomeTour({ t, onFinished }: HomeTourOptions): Driver {
  const reduceMotion = typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const isDark = document.documentElement.dataset.theme === 'dark'
    || document.documentElement.classList.contains('dark')

  return driver({
    animate: !reduceMotion,
    allowClose: true,
    allowKeyboardControl: true,
    disableActiveInteraction: true,
    focus: 'popover',
    overlayColor: isDark ? '#050505' : '#171715',
    overlayOpacity: isDark ? 0.68 : 0.5,
    overlayClickBehavior: 'none',
    popoverClass: 'barn-tour-popover',
    popoverOffset: 14,
    showButtons: ['next', 'previous', 'close'],
    showProgress: true,
    smoothScroll: true,
    stagePadding: 7,
    stageRadius: 14,
    skipMissingElement: true,
    waitForElement: 1200,
    progressText: t('homeTour.progress', { current: '{{current}}', total: '{{total}}' }),
    nextBtnText: t('homeTour.next'),
    prevBtnText: t('homeTour.previous'),
    doneBtnText: t('homeTour.done'),
    closeBtnLabel: t('homeTour.close'),
    onDestroyed: onFinished,
    steps: [
      {
        popover: {
          title: t('homeTour.welcomeTitle'),
          description: t('homeTour.welcomeDescription'),
          showButtons: ['next', 'close'],
        },
      },
      {
        element: '[data-tour="search"]',
        popover: {
          title: t('homeTour.searchTitle'),
          description: t('homeTour.searchDescription'),
          side: 'bottom',
          align: 'center',
        },
      },
      {
        element: '[data-tour="navigation"]',
        popover: {
          title: t('homeTour.navigationTitle'),
          description: t('homeTour.navigationDescription'),
          side: 'right',
          align: 'center',
        },
      },
      {
        element: '[data-tour="routines"]',
        popover: {
          title: t('homeTour.routinesTitle'),
          description: t('homeTour.routinesDescription'),
          side: 'bottom',
          align: 'start',
        },
      },
      {
        element: '[data-tour="composer"]',
        popover: {
          title: t('homeTour.composerTitle'),
          description: t('homeTour.composerDescription'),
          side: 'top',
          align: 'center',
        },
      },
      {
        element: '[data-tour="tasks"]',
        popover: {
          title: t('homeTour.tasksTitle'),
          description: t('homeTour.tasksDescription'),
          side: 'left',
          align: 'center',
        },
      },
    ],
  })
}
