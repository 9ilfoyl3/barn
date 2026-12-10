import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { AnimatedStatusIcon } from './components/AnimatedStatusIcon'
import {
  AnimatedToastStack,
  useAnimatedToastStack,
  type ToastInput,
} from './components/beui/components/motion/animated-toast-stack'
import './notifications.css'

const notifications = {
  show(_input: ToastInput): string {
    throw new Error('Notification stack is not mounted')
  },
}

export function AppToaster() {
  const { t } = useTranslation()
  const { toasts, showToast, dismissToast, pause, resume } = useAnimatedToastStack({
    defaultDuration: 4_200,
    limit: 3,
  })

  useEffect(() => {
    notifications.show = showToast
    return () => {
      notifications.show = () => {
        throw new Error('Notification stack is not mounted')
      }
    }
  }, [showToast])

  return (
    <AnimatedToastStack
      toasts={toasts}
      onDismiss={dismissToast}
      onPause={pause}
      onResume={resume}
      icons={{
        success: <AnimatedStatusIcon name="checkCircle" size={20} animateOnMount />,
        error: <AnimatedStatusIcon name="alertCircle" size={20} active />,
        loading: <AnimatedStatusIcon name="loading" size={20} />,
        info: <AnimatedStatusIcon name="activity" size={20} />,
      }}
      labels={{
        dismiss: t('notifications.dismiss'),
        more: t('notifications.more'),
        region: t('notifications.region'),
      }}
      offset={64}
      placement="fixed"
      portal
      position="top-center"
      className="barn-toast-stack"
      maxVisible={3}
    />
  )
}

export function notifySuccess(message: string): void {
  notifications.show({ status: 'success', title: message })
}

export function notifyError(message: string): void {
  notifications.show({ duration: 7_000, status: 'error', title: message })
}

export function notifyInfo(message: string): void {
  notifications.show({ status: 'info', title: message })
}

export function useErrorToast(error: string | undefined): void {
  useEffect(() => {
    if (error !== undefined && error.trim().length > 0) notifyError(error)
  }, [error])
}
