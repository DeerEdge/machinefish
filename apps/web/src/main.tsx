import '@fontsource-variable/geist'
import '@fontsource/departure-mono'
import '@fontsource/geist-pixel'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles/tokens.css'
import './styles/base.css'

// Set by the desktop app when the window has no native title bar (macOS).
document.documentElement.dataset.titlebar = new URLSearchParams(location.search).get('titlebar') ?? ''

// xterm measures glyph widths once, when a terminal opens, so the mono face must be loaded first.
await document.fonts.load('1em "Departure Mono"')

createRoot(document.getElementById('root') as HTMLElement).render(<App />)
