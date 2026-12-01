import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import UseAnimations from 'react-useanimations'
import logIn from 'react-useanimations/lib/logIn'
import Dither from './components/Dither'
import GradientText from './components/GradientText'
import { Button } from './components/Button'
import { Input } from './components/Input'
import { initializeAppLanguage } from './i18n'
import { MAX_USER_NAME_LENGTH, normalizeUserName } from './user-profile'
import './onboarding.css'

interface OnboardingProps {
  onComplete: (name: string) => void
}

const GRADIENT_COLORS = ['#4f5fd6', '#8b6cf6', '#38bdf8']
const LOG_IN_SPEED = 1.6
const LOG_IN_ANIMATION = logIn.animationData as { fr: number; ip: number; op: number }
const LOG_IN_DURATION_MS = Math.ceil(
  ((LOG_IN_ANIMATION.op - LOG_IN_ANIMATION.ip) / LOG_IN_ANIMATION.fr) * 1000 / LOG_IN_SPEED,
)

function BarnMark() {
  return (
    <svg className="onboarding__mark" viewBox="0 0 160 160" fill="none" aria-hidden="true">
      <path
        transform="translate(0 6)"
        fill="currentColor"
        d="M18 119 33 105 80 29l47 76 15 14h-30L80 66l-32 53H18Z"
      />
    </svg>
  )
}

export function Onboarding({ onComplete }: OnboardingProps) {
  const { t } = useTranslation()
  const inputRef = useRef<HTMLInputElement>(null)
  const enterTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [name, setName] = useState('')
  const [entering, setEntering] = useState(false)
  const normalizedName = normalizeUserName(name)
  const hasName = normalizedName.length > 0

  useEffect(() => {
    void initializeAppLanguage()
  }, [])

  useEffect(() => () => {
    if (enterTimerRef.current !== undefined) clearTimeout(enterTimerRef.current)
  }, [])

  useEffect(() => {
    const frame = requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(frame)
  }, [])

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (!hasName || entering) return
    setEntering(true)
    enterTimerRef.current = setTimeout(() => onComplete(normalizedName), LOG_IN_DURATION_MS)
  }

  return (
    <main className="onboarding" aria-label={t('onboarding.label')}>
      <div className="onboarding__background" aria-hidden="true">
        <Dither
          waveColor="#0c0c0c"
          backgroundColor="#ffffff"
          ditherMode="noise"
          pixelSize={1}
          colorNum={10}
          scale={0.6}
          waveSpeed={0.01}
          waveFrequency={4.2}
          waveAmplitude={0.51}
          contrast={1.1}
          brightness={0}
          mouseEffect="ripple"
          mouseRadius={0.16}
          mouseStrength={0.5}
          trail={0.15}
          enableMouseInteraction
          clickRipple={false}
          intro
          disableAnimation={false}
        />
      </div>

      <div className="onboarding__content">
        <div className="onboarding__logo" aria-hidden="true">
          <BarnMark />
        </div>

        <h1 className="onboarding__title">
          <span>{t('onboarding.createTitlePrefix')}</span>{' '}
          <GradientText
            className="onboarding__title-gradient"
            colors={GRADIENT_COLORS}
            animationSpeed={6}
            variant="linear"
            angle={110}
            scale={2.6}
            yoyo
            glow={0}
          >
            Barn
          </GradientText>
        </h1>

        <p className="onboarding__subtitle">{t('onboarding.nameTitle')}</p>

        <form className="onboarding__form" onSubmit={submit}>
          <div className={`onboarding__name-row${hasName ? ' is-ready' : ''}`}>
            <Input
              ref={inputRef}
              containerClassName="onboarding__name-field"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t('onboarding.namePlaceholder')}
              aria-label={t('onboarding.nameTitle')}
              maxLength={MAX_USER_NAME_LENGTH}
              autoComplete="given-name"
              spellCheck={false}
              disabled={entering}
            />

            <Button
              className="onboarding__enter-button"
              type="submit"
              variant="primary"
              size="lg"
              disabled={!hasName || entering}
              aria-hidden={!hasName}
              tabIndex={hasName ? 0 : -1}
              data-entering={entering ? 'true' : 'false'}
            >
              <span>{t('onboarding.enter')}</span>
              <UseAnimations
                key={entering ? 'entering' : 'idle'}
                animation={logIn}
                interaction="click-replay"
                autoplay={entering}
                speed={LOG_IN_SPEED}
                className="onboarding__login-icon"
                size={18}
                strokeColor="currentColor"
                fillColor="currentColor"
                aria-hidden="true"
              />
            </Button>
          </div>
        </form>
      </div>
    </main>
  )
}
