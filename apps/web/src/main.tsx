import '@fontsource-variable/geist'
import '@fontsource/departure-mono'
import '@fontsource/geist-pixel'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { mayOpen, PairPhone } from './PairPhone'
import { Clock } from './useMachinefish'
import './styles/tokens.css'
import './styles/base.css'

// Set by the desktop app when the window has no native title bar (macOS).
document.documentElement.dataset.titlebar = new URLSearchParams(location.search).get('titlebar') ?? ''

const away = () => document.documentElement.toggleAttribute('data-away', !document.hasFocus())
window.addEventListener('focus', away)
window.addEventListener('blur', away)
away()

// xterm measures glyph widths once, when a terminal opens, so the mono face must be loaded first.
await document.fonts.load('1em "Departure Mono"')

createRoot(document.getElementById('root') as HTMLElement).render(
  <Clock>{(await mayOpen()) ? <App /> : <PairPhone />}</Clock>,
)
