import { Globe, History, Plus, SquareTerminal, SunMoon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import s from './App.module.css'
import { firstLine, titleOf } from './activity'
import { Blocks } from './Blocks'
import { Logo } from './Logo'
import { Machines } from './Machines'
import { NeedsYou } from './NeedsYou'
import { StartTask } from './NewTask'
import { Plugins } from './Plugins'
import { Ports } from './Ports'
import { Search } from './Search'
import { notifying, Settings } from './Settings'
import { Sidebar } from './Sidebar'
import { Tasks } from './Tasks'
import { Timeline } from './Timeline'
import { UpdateNotice } from './UpdateNotice'
import u from './UpdateNotice.module.css'
import { Usage } from './Usage'
import { sessionBlock, useLayout } from './useLayout'
import { useMachinefish, useNetworks } from './useMachinefish'

const views = ['Workspace', 'Machines', 'Plugins', 'Settings', 'Ports'] as const
type Theme = 'light' | 'dark'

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
  // The machine whose Chats group the Tasks view shows in full, if it opened for that.
  const [chatsOf, setChatsOf] = useState<string>()
  const [timeline, setTimeline] = useState(() => localStorage.getItem('timeline') === 'open')
  useEffect(() => localStorage.setItem('timeline', timeline ? 'open' : 'closed'), [timeline])
  const [theme, setTheme] = useState(initialTheme)
  const [searching, setSearching] = useState(false)
  const { machines, tasks, requests, pairing, loaded, settings, spent, notice, self } = useMachinefish()
  const networks = useNetworks()
  // Agents an orchestrator's wait closed are only opened from its chat.
  const listed = tasks.filter(t => !t.closed)
  // A chat's view is its top chat's: the one the user started, or the terminal session an agent came from.
  const layout = useLayout(({ kind, target, session, network }) => {
    if (kind === 'session') return session
    if (kind !== 'task') return
    const all = network ? (networks.find(n => n.key === network)?.tasks ?? []) : tasks
    let id = target
    for (let t = all.find(t => t.id === id); t?.parentId; t = all.find(t => t.id === id)) id = t.parentId
    return id
  })
  const focused = layout.columns.flatMap(c => c.blocks).find(b => b.id === layout.focused)
  // A new terminal goes to the focused block's machine (in a task's worktree), else the first online one. A block of
  // a joined hub's names a machine that hub knows, not necessarily one of ours.
  const focusedTask = focused?.kind === 'task' ? tasks.find(t => t.id === focused.target) : undefined
  const near = focused?.kind === 'task' ? focusedTask?.machineId : focused?.network ? undefined : focused?.target
  const terminalOn = machines.find(m => m.online && m.id === near) ?? machines.find(m => m.online)
  const openTerminal = (id: string, options?: Parameters<typeof layout.open>[2]) => {
    layout.open('terminal', id, options)
    setView('Workspace')
  }
  // One block per machine as each hub sees it, focused if it's open.
  const openMachine = (id: string, network?: string) => {
    layout.open('machine', id, { id: network ? `machine/${network}/${id}` : `machine/${id}`, network })
    setView('Workspace')
  }
  const openSession = (machineId: string, key: string, worker?: string, network?: string) => {
    const on = network ? networks.find(n => n.key === network)?.machines : machines
    const session = on?.find(m => m.id === machineId)?.sessions?.find(t => t.key === key)
    const title = worker ? session?.workers.find(w => w.id === worker)?.description : session?.name
    layout.open('session', machineId, { id: sessionBlock(key, worker), session: key, worker, title, network })
    setView('Workspace')
  }
  // A maximized block takes the sidebar's room too, so maximizing even a lone block visibly does something.
  const wide = view === 'Workspace' && !!layout.maximized

  // The hub names a task only when it broadcasts it, so open the new top-level tasks after starting `count` of them
  // (two to compare models), side by side.
  const known = useRef<{ ids: Set<string>; left: number; chat?: string }>(undefined)
  const startingTask = (count = 1) => {
    known.current = { ids: new Set(tasks.map(t => t.id)), left: count }
  }
  const started = tasks.find(t => known.current && !t.parentId && !known.current.ids.has(t.id))
  useEffect(() => {
    if (!started || !known.current) return
    known.current.ids.add(started.id)
    // Compared chats share the first one's view.
    layout.open('task', started.id, { chat: known.current.chat })
    known.current.chat ??= started.id
    if (!--known.current.left) known.current = undefined
    setView('Workspace')
  }, [started, layout.open])

  // While the window is in the background, a chat finishing, failing or waiting on the user shows a system
  // notification, which opens it.
  const seen = useRef<{ running: Set<string>; requests: Set<string> }>(undefined)
  // Clicked later, so it opens the chat into the layout as it is by then.
  const openChat = useRef<(id: string) => void>(undefined)
  openChat.current = id => {
    layout.open('task', id)
    setView('Workspace')
  }
  useEffect(() => {
    if (!loaded) return
    const before = seen.current
    const running = new Set(tasks.filter(t => t.status === 'running').map(t => t.id))
    seen.current = { running, requests: new Set(requests.map(r => r.id)) }
    if (!before || document.hasFocus() || !notifying()) return
    const notify = (title: string, body: string, id: string) => {
      try {
        new Notification(title, { body, tag: id }).onclick = () => {
          window.machinefish ? window.machinefish.focus() : window.focus()
          openChat.current?.(id)
        }
      } catch {} // a mobile browser notifies only through a service worker
    }
    for (const t of tasks)
      if (!t.parentId && before.running.has(t.id) && !running.has(t.id))
        notify(t.status === 'done' ? 'Chat finished' : 'Chat failed', firstLine(titleOf(t)), t.id)
    for (const r of requests) if (!before.requests.has(r.id)) notify(`${r.from} needs you`, r.action, r.taskId)
  }, [loaded, tasks, requests])

  // Blocks of tasks the hub no longer has (it restarted) would only hold space; another hub's say so in their block.
  const gone = loaded
    ? layout.blocks.filter(b => b.kind === 'task' && !b.network && !tasks.some(t => t.id === b.target))
    : []
  useEffect(() => {
    for (const b of gone) layout.close(b.id)
  }, [gone, layout.close])

  // A start form's "Set up" link, wherever it shows; the hash goes, so the next click counts as a change too.
  useEffect(() => {
    const go = () => {
      if (location.hash !== '#cloud') return
      history.replaceState(null, '', location.pathname + location.search)
      setView('Settings')
      requestAnimationFrame(() => document.getElementById('cloud')?.scrollIntoView())
    }
    window.addEventListener('hashchange', go)
    return () => window.removeEventListener('hashchange', go)
  }, [])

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
        {window.machinefish && (
          <button
            type="button"
            aria-label="New browser"
            title="New browser"
            onClick={() => {
              layout.open('browser', '')
              setView('Workspace')
            }}
          >
            <Globe />
            <Plus />
          </button>
        )}
        <button
          type="button"
          aria-label="New terminal"
          title={terminalOn ? `New terminal on ${terminalOn.id}` : 'No machine online'}
          disabled={!terminalOn}
          onClick={() =>
            terminalOn &&
            openTerminal(terminalOn.id, {
              cwd: focusedTask?.machineId === terminalOn.id ? `~/.machinefish/worktrees/${focusedTask.id}` : undefined,
            })
          }
        >
          <SquareTerminal />
          <Plus />
        </button>
        <NeedsYou requests={requests} pairing={pairing} tasks={tasks} />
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
          networks={networks}
          tasks={listed}
          settings={settings}
          loaded={loaded}
          self={self}
          selected={(focused?.kind === 'task' ? focused.target : focused?.id) ?? ''}
          onSelect={(id, network) => {
            layout.open('task', id, { network })
            setView('Workspace')
          }}
          onOpenMachine={openMachine}
          onOpenSession={openSession}
          terminals={layout.blocks}
          onTerminal={(machine, cwd, command, id: string = crypto.randomUUID()) =>
            openTerminal(machine, {
              id,
              chat: id,
              cwd,
              command,
              title:
                command.cli === 'codex'
                  ? 'Codex cloud'
                  : command.action === 'start' && command.value
                    ? firstLine(command.value)
                    : 'Claude cloud',
            })
          }
          onSearch={() => setSearching(true)}
          onShowTasks={() => {
            setChatsOf(undefined)
            setView('Tasks')
          }}
          onViewChats={id => {
            setChatsOf(id)
            setView('Tasks')
          }}
          onStartTask={startingTask}
          onUsage={() => setView('Usage')}
        />
      )}
      <main className={s.main}>
        {view === 'Workspace' ? (
          layout.columns.length ? (
            <Blocks
              layout={layout}
              tasks={tasks}
              machines={machines}
              networks={networks}
              settings={settings}
              onStart={startingTask}
            />
          ) : (
            <StartTask
              machines={machines}
              tasks={tasks}
              settings={settings}
              onStart={startingTask}
              onRun={(id, command) => openTerminal(id, { command })}
            />
          )
        ) : view === 'Machines' ? (
          <Machines machines={[...machines, ...networks.flatMap(n => n.machines.map(m => ({ ...m, from: n.name })))]} />
        ) : view === 'Plugins' ? (
          <Plugins machines={machines} onRun={(id, command) => openTerminal(id, { command })} />
        ) : view === 'Settings' ? (
          <Settings
            settings={settings}
            machines={machines}
            tasks={tasks}
            onRun={(id, command) => openTerminal(id, { command })}
          />
        ) : view === 'Ports' ? (
          <Ports
            machines={machines}
            networks={networks}
            tasks={tasks}
            onOpenTask={(id, network) => {
              layout.open('task', id, { network })
              setView('Workspace')
            }}
            onOpenTerminal={(machineId, key) => openTerminal(machineId, { id: key })}
            onBrowse={
              window.machinefish &&
              (url => {
                layout.open('browser', '', { url })
                setView('Workspace')
              })
            }
          />
        ) : view === 'Tasks' ? (
          <Tasks
            key={chatsOf}
            chats={chatsOf}
            onStart={startingTask}
            tasks={listed}
            machines={machines}
            onOpen={id => {
              layout.open('task', id)
              setView('Workspace')
            }}
            onOpenSession={openSession}
          />
        ) : (
          <Usage
            machines={machines}
            settings={settings}
            spent={spent}
            onRun={(id, command) => openTerminal(id, { command })}
          />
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
