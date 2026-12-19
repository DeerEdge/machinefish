import { History, Plus, SquareTerminal, SunMoon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Agents } from './Agents'
import s from './App.module.css'
import { Blocks } from './Blocks'
import { network } from './hub'
import { Logo } from './Logo'
import { Machines } from './Machines'
import { NeedsYou } from './NeedsYou'
import { StartTask } from './NewTask'
import { Plugins } from './Plugins'
import { Search } from './Search'
import { Settings } from './Settings'
import { Sidebar } from './Sidebar'
import { Tasks } from './Tasks'
import { Timeline } from './Timeline'
import { UpdateNotice } from './UpdateNotice'
import u from './UpdateNotice.module.css'
import { Usage } from './Usage'
import { sessionBlock, useLayout } from './useLayout'
import { useMachinefish } from './useMachinefish'

const views = ['Workspace', 'Machines', 'Agents', 'Plugins', 'Settings'] as const
type Theme = 'light' | 'dark'

// This hub's own view, from another hub's.
const home = new URLSearchParams(location.search)
home.delete('network')

function initialTheme(): Theme {
  const saved = localStorage.getItem('theme')
  if (saved === 'light' || saved === 'dark') return saved
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function App() {
  // Usage and Tasks open from the sidebar rather than the header.
  type View = (typeof views)[number] | 'Usage' | 'Tasks'
  // Restored after a reload or restart, like the layout.
  const [view, setView] = useState<View>(() => {
    const saved = localStorage.getItem('view')
    return [...views, 'Usage' as const, 'Tasks' as const].find(v => v === saved) ?? 'Workspace'
  })
  useEffect(() => localStorage.setItem('view', view), [view])
  const [timeline, setTimeline] = useState(() => localStorage.getItem('timeline') === 'open')
  useEffect(() => localStorage.setItem('timeline', timeline ? 'open' : 'closed'), [timeline])
  const [theme, setTheme] = useState(initialTheme)
  const [searching, setSearching] = useState(false)
  const { machines, tasks, requests, loaded, settings, notice } = useMachinefish()
  // Agents an orchestrator's wait closed are only opened from its chat.
  const listed = tasks.filter(t => !t.closed)
  const layout = useLayout()
  const focused = layout.columns.flatMap(c => c.blocks).find(b => b.id === layout.focused)
  // A new terminal goes to the focused block's machine (in a task's worktree), else the first online one.
  const focusedTask = focused?.kind === 'task' ? tasks.find(t => t.id === focused.target) : undefined
  const near = focused?.kind === 'terminal' ? focused.target : focusedTask?.machineId
  const terminalOn = machines.find(m => m.online && m.id === near) ?? machines.find(m => m.online)
  const openTerminal = (id: string, options?: Parameters<typeof layout.open>[2]) => {
    layout.open('terminal', id, options)
    setView('Workspace')
  }
  const openSession = (machineId: string, key: string, worker?: string) => {
    const session = machines.find(m => m.id === machineId)?.sessions?.find(t => t.key === key)
    const title = worker ? session?.workers.find(w => w.id === worker)?.description : session?.name
    layout.open('session', machineId, { id: sessionBlock(key, worker), session: key, worker, title })
    setView('Workspace')
  }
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
    setView('Workspace')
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
        {network && (
          <a className={s.network} href={`?${home}`}>
            Read only · back to this computer
          </a>
        )}
        {!network && (
          <button
            type="button"
            aria-label="New terminal"
            title={terminalOn ? `New terminal on ${terminalOn.id}` : 'No machine online'}
            disabled={!terminalOn}
            onClick={() =>
              terminalOn &&
              openTerminal(terminalOn.id, {
                cwd:
                  focusedTask?.machineId === terminalOn.id ? `~/.machinefish/worktrees/${focusedTask.id}` : undefined,
              })
            }
          >
            <SquareTerminal />
            <Plus />
          </button>
        )}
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
      <Search
        open={searching}
        onOpenChange={setSearching}
        machines={machines}
        tasks={tasks}
        views={[...views, 'Usage' as const, 'Tasks' as const]}
        onView={setView}
        onMachine={() => setView('Machines')}
        onTask={id => {
          layout.open('task', id)
          setView('Workspace')
        }}
        onSession={openSession}
      />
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
          onOpenTerminal={openTerminal}
          onOpenSession={openSession}
          onSearch={() => setSearching(true)}
          onShowTasks={() => setView('Tasks')}
          onStartTask={startingTask}
          onUsage={() => setView('Usage')}
        />
      )}
      <main className={s.main}>
        {view === 'Workspace' ? (
          layout.columns.length ? (
            <Blocks layout={layout} tasks={tasks} machines={machines} />
          ) : (
            !network && <StartTask machines={machines} tasks={tasks} settings={settings} onStart={startingTask} />
          )
        ) : view === 'Machines' ? (
          <Machines machines={machines} />
        ) : view === 'Agents' ? (
          <Agents
            tasks={listed}
            onOpen={id => {
              layout.open('task', id)
              setView('Workspace')
            }}
          />
        ) : view === 'Plugins' ? (
          <Plugins machines={machines} onRun={(id, command) => openTerminal(id, { command })} />
        ) : view === 'Settings' ? (
          <Settings settings={settings} machines={machines} />
        ) : view === 'Tasks' ? (
          <Tasks
            tasks={listed}
            machines={machines}
            onOpen={id => {
              layout.open('task', id)
              setView('Workspace')
            }}
            onOpenSession={openSession}
          />
        ) : (
          <Usage machines={machines} onRun={(id, command) => openTerminal(id, { command })} />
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
