import { Bell, Plus, SunMoon } from 'lucide-react'
import { useEffect, useState } from 'react'
import s from './App.module.css'
import { Sidebar } from './Sidebar'
import { Terminal } from './Terminal'
import { useFleet } from './useFleet'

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
  const [selected, setSelected] = useState('')
  const [terminal, setTerminal] = useState('')
  const machines = useFleet()

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('theme', theme)
  }, [theme])

  return (
    <div className={s.app}>
      <header className={s.header}>
        <span className={s.brand}>fleet</span>
        <div className={s.views}>
          {views.map(v => (
            <button type="button" key={v} aria-pressed={v === view} onClick={() => setView(v)}>
              {v}
            </button>
          ))}
        </div>
        <span className={s.spacer} />
        <button type="button">
          <Bell /> 3 need you
        </button>
        <button type="button">
          <Plus /> Task
        </button>
        <button type="button" aria-label="Toggle theme" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
          <SunMoon />
        </button>
      </header>
      <Sidebar machines={machines} selected={selected} onSelect={setSelected} onOpenTerminal={setTerminal} />
      <main className={s.main}>
        {terminal ? (
          <Terminal key={terminal} machineId={terminal} />
        ) : (
          <span className={s.empty}>{view} view lands in a later PR.</span>
        )}
      </main>
    </div>
  )
}
