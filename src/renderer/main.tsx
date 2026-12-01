import '@fontsource-variable/public-sans'
import '@fontsource-variable/jetbrains-mono'
import '@fontsource-variable/inter'
import React, { useState } from 'react'
import ReactDOM from 'react-dom/client'
import { App } from './App'
import { Onboarding } from './Onboarding'
import { requestHomeTour } from './home-tour'
import { persistUserName, readStoredUserName } from './user-profile'
import { TooltipProvider } from './components/ui/tooltip'
import 'driver.js/dist/driver.css'
import './i18n'
import './styles.css'
import './home-tour.css'

const colorScheme = window.matchMedia('(prefers-color-scheme: dark)')
const syncThemeClass = (): void => {
  document.documentElement.classList.toggle('dark', colorScheme.matches)
}

syncThemeClass()
colorScheme.addEventListener('change', syncThemeClass)

function Root() {
  const [userName, setUserName] = useState<string | undefined>(() => readStoredUserName())

  if (userName === undefined) {
    return (
      <Onboarding
        onComplete={(name) => {
          requestHomeTour()
          setUserName(persistUserName(name))
        }}
      />
    )
  }

  return <App userName={userName} />
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <TooltipProvider delayDuration={350} skipDelayDuration={120}>
      <Root />
    </TooltipProvider>
  </React.StrictMode>,
)
