import type { CSSProperties, ReactElement, ReactNode } from 'react'

export type DockTheme = 'light' | 'dark'
export type DockPosition = 'top' | 'bottom' | 'left' | 'right'

export interface DockMenuItem {
  label?: string
  icon?: ReactNode
  shortcut?: string
  checked?: boolean
  disabled?: boolean
  separator?: boolean
  items?: DockMenuItem[]
  onClick?: () => void
}

export interface DockItem {
  icon?: ReactNode
  label?: string
  badge?: ReactNode
  active?: boolean
  disabled?: boolean
  separator?: boolean
  className?: string
  menu?: DockMenuItem[]
  onClick?: () => void
}

export interface DockProps {
  items?: DockItem[]
  position?: DockPosition
  theme?: DockTheme
  baseItemSize?: number
  magnification?: number
  distance?: number
  panelHeight?: number
  gap?: number
  roundness?: number
  spring?: { mass?: number; stiffness?: number; damping?: number }
  bounce?: boolean
  autoHide?: boolean
  tiles?: boolean
  showLabels?: boolean
  showIndicators?: boolean
  showBadges?: boolean
  badgeColor?: string
  accentColor?: string
  ariaLabel?: string
  className?: string
  style?: CSSProperties
}

export default function Dock(props: DockProps): ReactElement
