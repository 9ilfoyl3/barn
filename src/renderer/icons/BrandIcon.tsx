import type { ComponentType, CSSProperties } from 'react'
import {
  ApiOutlined,
  CalendarOutlined,
  CloudOutlined,
  DingtalkOutlined,
  GithubFilled,
  MailOutlined,
} from '@ant-design/icons'
import { BarnMark } from './BarnMark'

export type AppBrandKey = 'barn' | 'calendar' | 'cloud' | 'dingtalk' | 'email' | 'github' | 'unknown'

type BrandGlyph = ComponentType<{
  'aria-hidden'?: boolean | 'true' | 'false' | undefined
  className?: string | undefined
  style?: CSSProperties | undefined
}>

const APP_BRAND_GLYPHS: Record<Exclude<AppBrandKey, 'barn'>, BrandGlyph> = {
  calendar: CalendarOutlined,
  cloud: CloudOutlined,
  dingtalk: DingtalkOutlined,
  email: MailOutlined,
  github: GithubFilled,
  unknown: ApiOutlined,
}

/** Normalize connector kinds and routine source labels to one app-brand key. */
export function brandKeyFor(value: string | undefined): AppBrandKey {
  const normalized = value?.trim().toLowerCase() ?? ''
  if (normalized.includes('github')) return 'github'
  if (normalized.includes('dingtalk') || normalized.includes('dingding')) return 'dingtalk'
  if (normalized.includes('mail') || normalized.includes('email')) return 'email'
  if (normalized.includes('calendar')) return 'calendar'
  if (normalized.includes('cloud')) return 'cloud'
  if (normalized.startsWith('barn')) return 'barn'
  return 'unknown'
}

export function AppBrandIcon({
  brand,
  className,
  size = 16,
}: {
  brand: AppBrandKey
  className?: string
  size?: number
}) {
  if (brand === 'barn') return <BarnMark className={className} size={size} />
  const Icon = APP_BRAND_GLYPHS[brand]
  return <Icon aria-hidden="true" className={className} style={{ fontSize: size }} />
}
