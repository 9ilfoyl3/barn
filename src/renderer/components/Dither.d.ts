import type { CSSProperties, ReactElement } from 'react'

export type DitherColor = string | readonly number[]

export interface DitherProps {
  waveSpeed?: number
  waveFrequency?: number
  waveAmplitude?: number
  waveColor?: DitherColor
  backgroundColor?: DitherColor
  colorNum?: number
  pixelSize?: number
  disableAnimation?: boolean
  enableMouseInteraction?: boolean
  mouseRadius?: number
  ditherMode?: 'bayer' | 'bayer4' | 'bayer2' | 'halftone' | 'lines' | 'crosshatch' | 'noise' | 'none'
  palette?: DitherColor[]
  scale?: number
  contrast?: number
  brightness?: number
  mouseEffect?: 'erase' | 'reveal' | 'ripple'
  mouseStrength?: number
  trail?: number
  clickRipple?: boolean
  intro?: boolean
  dpr?: number
  className?: string
  style?: CSSProperties
}

export default function Dither(props: DitherProps): ReactElement
