import { Bell, SunMoon } from 'lucide-react'
import { useEffect, useState } from 'react'
import s from './App.module.css'
import { NewTask } from './NewTask'
import { Sidebar } from './Sidebar'
import { TaskView } from './TaskView'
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
  const { machines, tasks } = useFleet()
  const task = tasks.find(t => t.id === selected)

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
        <NewTask machines={machines} />
        <button type="button" aria-label="Toggle theme" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
          <SunMoon />
        </button>
      </header>
      <Sidebar
        machines={machines}
        tasks={tasks}
        selected={selected}
        onSelect={id => {
          setSelected(id)
          setTerminal('')
        }}
        onOpenTerminal={id => {
          setTerminal(id)
          setSelected('')
        }}
      />
      <main className={s.main}>
        {task ? (
          <TaskView key={task.id} task={task} />
        ) : terminal ? (
          <Terminal key={terminal} machineId={terminal} />
        ) : (
          <span className={s.empty}>{view} view lands in a later PR.</span>
        )}
      </main>
    </div>
  )
}
