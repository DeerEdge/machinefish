import { History, SunMoon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Agents } from './Agents'
import s from './App.module.css'
import { Blocks } from './Blocks'
import { Logo } from './Logo'
import { Machines } from './Machines'
import { NeedsYou } from './NeedsYou'
import { StartTask } from './NewTask'
import { Plugins } from './Plugins'
import { Settings } from './Settings'
import { Sidebar } from './Sidebar'
import { Timeline } from './Timeline'
import { UpdateNotice } from './UpdateNotice'
import u from './UpdateNotice.module.css'
import { Usage } from './Usage'
import { useLayout } from './useLayout'
import { useMachinefish } from './useMachinefish'

const views = ['Workspace', 'Board', 'Machines', 'Agents', 'Plugins', 'Settings'] as const
type Theme = 'light' | 'dark'

function initialTheme(): Theme {
  const saved = localStorage.getItem('theme')
  if (saved === 'light' || saved === 'dark') return saved
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function App() {
  // Usage opens from the sidebar rather than the header.
  type View = (typeof views)[number] | 'Usage'
  // Restored after a reload or restart, like the layout.
  const [view, setView] = useState<View>(() => {
    const saved = localStorage.getItem('view')
    return [...views, 'Usage' as const].find(v => v === saved) ?? 'Workspace'
  })
  useEffect(() => localStorage.setItem('view', view), [view])
  const [timeline, setTimeline] = useState(() => localStorage.getItem('timeline') === 'open')
  useEffect(() => localStorage.setItem('timeline', timeline ? 'open' : 'closed'), [timeline])
  const [theme, setTheme] = useState(initialTheme)
  const { machines, tasks, requests, loaded, settings, notice } = useMachinefish()
  // Agents an orchestrator's wait closed are only opened from its chat.
  const listed = tasks.filter(t => !t.closed)
  const layout = useLayout()
  const focused = layout.columns.flatMap(c => c.blocks).find(b => b.id === layout.focused)
  // A maximized block takes the sidebar's room too, so maximizing even a lone block visibly does something.
  const wide = view === 'Workspace' && !!layout.maximized

  // The hub names a task only when it broadcasts it, so open the first new top-level task after starting one.
  const known = useRef<Set<string>>(undefined)
  const startingTask = () => {
    known.current = new Set(tasks.map(t => t.id))
  }
  const started = tasks.find(t => known.current && !t.parentId && !known.current.has(t.id))
  useEffect(() => {
    if (!started) return
    known.current = undefined
    layout.open('task', started.id)
  }, [started, layout.open])

  // Blocks of tasks the hub no longer has (it restarted) would only hold space.
  const gone = loaded
    ? layout.columns.flatMap(c => c.blocks).filter(b => b.kind === 'task' && !tasks.some(t => t.id === b.target))
    : []
  useEffect(() => {
    for (const b of gone) layout.close(b.id)
  }, [gone, layout.close])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('theme', theme)
  }, [theme])

  return (
    <div className={[s.app, wide && s.wide, timeline && s.withTimeline].filter(Boolean).join(' ')}>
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
        <button type="button" className={s.toggle} aria-pressed={timeline} onClick={() => setTimeline(!timeline)}>
          <History /> Timeline
        </button>
        <button type="button" aria-label="Toggle theme" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
          <SunMoon />
        </button>
      </header>
      <UpdateNotice />
      {notice && <output className={`${u.notice} ${u.toast}`}>{notice}</output>}
      {!wide && (
        <Sidebar
          machines={machines}
          tasks={listed}
          settings={settings}
          selected={(focused?.kind === 'task' ? focused.target : focused?.id) ?? ''}
          onSelect={id => {
            layout.open('task', id)
            setView('Workspace')
          }}
          onOpenTerminal={(id, key) => {
            layout.open('terminal', id, undefined, key)
            setView('Workspace')
          }}
          onShowTasks={() => setView('Agents')}
          onStartTask={startingTask}
          onUsage={() => setView('Usage')}
        />
      )}
      <main className={s.main}>
        {view === 'Workspace' ? (
          layout.columns.length ? (
            <Blocks layout={layout} tasks={tasks} />
          ) : (
            <StartTask machines={machines} tasks={tasks} settings={settings} onStart={startingTask} />
          )
        ) : view === 'Machines' ? (
          <Machines
            machines={machines}
            onRun={(id, command) => {
              layout.open('terminal', id, command)
              setView('Workspace')
            }}
          />
        ) : view === 'Agents' ? (
          <Agents
            tasks={listed}
            onOpen={id => {
              layout.open('task', id)
              setView('Workspace')
            }}
          />
        ) : view === 'Plugins' ? (
          <Plugins machines={machines} />
        ) : view === 'Settings' ? (
          <Settings settings={settings} machines={machines} />
        ) : view === 'Usage' ? (
          <Usage machines={machines} />
        ) : (
          <span className={s.empty}>{view} view lands in a later PR.</span>
        )}
      </main>
      {timeline && (
        <Timeline
          tasks={tasks}
          onOpen={id => {
            layout.open('task', id)
            setView('Workspace')
          }}
          onClose={() => setTimeline(false)}
        />
      )}
    </div>
  )
}
