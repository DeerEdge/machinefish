import { Bell, Plus, SunMoon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Sidebar } from './Sidebar'

const views = ['Workspace', 'Board', 'Machines'] as const
type Theme = 'light' | 'dark'

function initialTheme(): Theme {
  const saved = localStorage.getItem('theme')
  if (saved === 'light' || saved === 'dark') return saved
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function App() {
  const [view, setView] = useState<(typeof views)[number]>('Workspace')
  const [theme, setTheme] = useState(initialTheme)
  const [selected, setSelected] = useState('s1')

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('theme', theme)
  }, [theme])

  return (
    <div className="app">
      <header>
        <b>fleet</b>
        <div className="segmented">
          {views.map(v => <button key={v} aria-pressed={v === view} onClick={() => setView(v)}>{v}</button>)}
        </div>
        <span className="spacer" />
        <button><Bell /> 3 need you</button>
        <button><Plus /> Task</button>
        <button aria-label="Toggle theme" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}><SunMoon /></button>
      </header>
      <Sidebar selected={selected} onSelect={setSelected} />
      <main><p className="empty">{view} view lands in the next PR.</p></main>
    </div>
  )
}
