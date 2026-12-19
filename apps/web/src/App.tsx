import { SunMoon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Agents } from './Agents'
import s from './App.module.css'
import { Blocks } from './Blocks'
import { Logo } from './Logo'
import { Machines } from './Machines'
import { NeedsYou } from './NeedsYou'
import { NewTask } from './NewTask'
import { Sidebar } from './Sidebar'
import { useLayout } from './useLayout'
import { useMachinefish } from './useMachinefish'

const views = ['Workspace', 'Board', 'Machines', 'Agents'] as const
type Theme = 'light' | 'dark'

function initialTheme(): Theme {
  const saved = localStorage.getItem('theme')
  if (saved === 'light' || saved === 'dark') return saved
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function App() {
  const [view, setView] = useState<(typeof views)[number]>('Workspace')
  const [theme, setTheme] = useState(initialTheme)
  const { machines, tasks, requests } = useMachinefish()
  const layout = useLayout()
  const focused = layout.columns.flatMap(c => c.blocks).find(b => b.id === layout.focused)

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('theme', theme)
  }, [theme])

  return (
    <div className={s.app}>
      <header className={s.header}>
        <span className={s.brand}>
          <Logo />
          machinefish
        </span>
        <div className={s.views}>
          {views.map(v => (
            <button type="button" key={v} aria-pressed={v === view} onClick={() => setView(v)}>
              {v}
            </button>
          ))}
        </div>
        <span className={s.spacer} />
        <NeedsYou requests={requests} tasks={tasks} />
        <NewTask machines={machines} />
        <button type="button" aria-label="Toggle theme" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
          <SunMoon />
        </button>
      </header>
      <Sidebar
        machines={machines}
        tasks={tasks}
        selected={focused?.kind === 'task' ? focused.target : ''}
        onSelect={id => layout.open('task', id)}
        onOpenTerminal={id => layout.open('terminal', id)}
      />
      <main className={s.main}>
        {view === 'Workspace' ? (
          <Blocks layout={layout} tasks={tasks} />
        ) : view === 'Machines' ? (
          <Machines machines={machines} />
        ) : view === 'Agents' ? (
          <Agents
            tasks={tasks}
            onOpen={id => {
              layout.open('task', id)
              setView('Workspace')
            }}
          />
        ) : (
          <span className={s.empty}>{view} view lands in a later PR.</span>
        )}
      </main>
    </div>
  )
}
