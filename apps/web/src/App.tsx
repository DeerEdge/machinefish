import { ArrowLeft, Ellipsis, GitGraph, Globe, History, Plus, SquareTerminal, SunMoon } from 'lucide-react'
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import s from './App.module.css'
import { firstLine, titleOf } from './activity'
import { Blocks } from './Blocks'
import { copiesOf } from './copies'
import { Git } from './Git'
import { onPhone } from './hub'
import { Listening } from './Listening'
import { Logo } from './Logo'
import { places } from './local'
import { Machines } from './Machines'
import { Menu, type Option } from './Menu'
import { NeedsYou } from './NeedsYou'
import { StartTask } from './NewTask'
import { Plugins } from './Plugins'
import { Ports } from './Ports'
import { Search } from './Search'
import { notifying, Settings } from './Settings'
import { Sidebar } from './Sidebar'
import { Storage } from './Storage'
import { Tasks } from './Tasks'
import { Timeline } from './Timeline'
import { useTheme } from './theme'
import { UpdateNotice } from './UpdateNotice'
import u from './UpdateNotice.module.css'
import { Usage } from './Usage'
import { UsageBar } from './UsageBar'
import { useCompact } from './useCompact'
import { sessionBlock, useLayout } from './useLayout'
import { startingMachine, useMachinefish, useNetworks } from './useMachinefish'

const views = onPhone
  ? (['Workspace'] as const)
  : (['Workspace', 'Machines', 'Plugins', 'Settings', 'Storage', 'Ports'] as const)

export function App() {
  type View = (typeof views)[number] | 'Usage' | 'Tasks'
  const compact = useCompact()
  const [detail, setDetail] = useState(false)
  const [view, show] = useState<View>(() => {
    const saved = localStorage.getItem('view')
    return [...views, 'Usage' as const, 'Tasks' as const].find(v => v === saved) ?? 'Workspace'
  })
  useEffect(() => localStorage.setItem('view', view), [view])
  // The machine whose Chats group the Tasks view shows in full, if it opened for that.
  const [chatsOf, setChatsOf] = useState<string>()
  // What the right column shows, if anything.
  const [drawer, setDrawer] = useState(() =>
    (['timeline', 'git'] as const).find(d => localStorage.getItem(d) === 'open' && !(d === 'git' && onPhone)),
  )
  useEffect(() => {
    for (const d of ['timeline', 'git']) localStorage.setItem(d, d === drawer ? 'open' : 'closed')
  }, [drawer])
  const timeline = drawer === 'timeline'
  const gitOpen = !compact && drawer === 'git'
  const [counts, setCounts] = useState('')
  const theme = useTheme()
  const [searching, setSearching] = useState(false)
  const { machines: reported, tasks, requests, pairing, loaded, settings, spent, notice, self } = useMachinefish()
  const machines = onPhone ? reported.map(m => ({ ...m, sessions: undefined, history: undefined })) : reported
  const networks = useNetworks()
  useEffect(() => {
    Object.assign(places, { machines, networks, self })
  })
  const home = compact && !detail

  // Safari shrinks only the visual viewport when the keyboard opens.
  useEffect(() => {
    const viewport = window.visualViewport
    if (!compact || !viewport) return
    const sheet = new CSSStyleSheet()
    document.adoptedStyleSheets.push(sheet)
    const resize = () => {
      sheet.replaceSync(viewport.scale === 1 ? `:root { --visible-height: ${viewport.height}px }` : '')
    }
    resize()
    viewport.addEventListener('resize', resize)
    return () => {
      viewport.removeEventListener('resize', resize)
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== sheet)
    }
  }, [compact])
  const setView = useCallback(
    (next: View) => {
      show(next)
      if (compact) {
        const url = location.pathname + location.search
        if (!history.state?.detail) history.pushState({ detail: true }, '', url)
        else if (location.hash) history.replaceState({ detail: true }, '', url)
        setDetail(true)
      }
    },
    [compact],
  )
  const back = () => {
    if (history.state?.detail) history.back()
    else {
      history.replaceState(null, '', location.pathname + location.search)
      setDetail(false)
    }
  }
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
  // A new terminal goes to the focused block's machine (in a task's worktree), else this computer's. A block of
  // a joined hub's names a machine that hub knows, not necessarily one of ours.
  const focusedTask = focused?.kind === 'task' ? tasks.find(t => t.id === focused.target) : undefined
  const near = focused?.kind === 'task' ? focusedTask?.machineId : focused?.network ? undefined : focused?.target
  const terminalOn = startingMachine(machines, near)
  const gitTask = focused?.network
    ? networks.find(n => n.key === focused.network)?.tasks.find(t => t.id === focused.target)
    : focusedTask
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
  const wide = !compact && view === 'Workspace' && !!layout.maximized

  // The hub names a task only when it broadcasts it, so open the new top-level tasks after starting `count` of them
  // (two to compare models), side by side.
  const known = useRef<{ ids: Set<string>; left: number; chat?: string }>(undefined)
  const startingTask = (count = 1) => {
    known.current = { ids: new Set(tasks.map(t => t.id)), left: count }
  }
  useEffect(() => {
    for (const t of tasks) {
      const start = known.current
      if (!start || t.parentId || start.ids.has(t.id)) continue
      start.ids.add(t.id)
      // Compared chats share the first one's view.
      layout.open('task', t.id, { chat: start.chat })
      if (!start.chat) start.chat = t.id
      if (!--start.left) known.current = undefined
      setView('Workspace')
    }
  }, [tasks, layout.open, setView])

  // While the window is in the background, a chat finishing, failing or waiting on the user shows a system
  // notification, which opens it.
  const seen = useRef<{ running: Set<string>; requests: Set<string> }>(undefined)
  // Clicked later, so it opens the chat into the layout as it is by then.
  const openChat = useRef<(id: string, network?: string) => void>(undefined)
  useEffect(() => {
    openChat.current = (id, network) => {
      layout.open('task', id, { network })
      setView('Workspace')
    }
  })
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
    // A finished agent's orchestrator is told, but one that failed may need the user.
    for (const t of tasks)
      if ((!t.parentId || (t.status === 'failed' && t.unread)) && before.running.has(t.id) && !running.has(t.id))
        notify(
          t.status === 'done' ? 'Chat finished' : t.parentId ? 'Agent failed' : 'Chat failed',
          firstLine(titleOf(t)),
          t.id,
        )
    for (const r of requests) if (!before.requests.has(r.id)) notify(`${r.from} needs you`, r.action, r.taskId)
  }, [loaded, tasks, requests])

  // Blocks of tasks the hub no longer has (it restarted) would only hold space; another hub's say so in their block.
  const gone = loaded
    ? layout.blocks.filter(b => b.kind === 'task' && !b.network && !tasks.some(t => t.id === b.target))
    : []
  useEffect(() => {
    for (const b of gone) layout.close(b.id)
  }, [gone, layout.close])

  const route = useEffectEvent((initial = false) => {
    const id = location.hash.match(/^#chat-(.+)$/)?.[1]
    if (id && tasks.some(t => t.id === id)) {
      if (compact && !history.state?.detail) {
        const url = location.href
        if (initial) {
          history.replaceState(null, '', location.pathname + location.search)
          history.pushState({ detail: true }, '', url)
        } else history.replaceState({ detail: true }, '', url)
      }
      layout.open('task', id)
      show('Workspace')
      setDetail(true)
    } else if (!onPhone && location.hash.startsWith('#cloud')) {
      show('Settings')
      setDetail(true)
    } else setDetail(!!history.state?.detail)
  })
  useEffect(() => {
    if (!loaded) return
    const go = () => route()
    route(true)
    window.addEventListener('hashchange', go)
    window.addEventListener('popstate', go)
    return () => {
      window.removeEventListener('hashchange', go)
      window.removeEventListener('popstate', go)
    }
  }, [loaded])

  const menu: Option[] = [
    ['Tasks', 'Tasks'],
    ['Usage', 'Usage'],
    ['theme', 'Toggle theme'],
  ]
  if (compact && !onPhone) {
    for (const v of views) menu.push([v, v])
    if (terminalOn) menu.push(['terminal', 'New terminal'])
    if (window.machinefish) menu.push(['browser', 'New browser'])
    menu.push(['timeline', 'Timeline'])
    for (const b of layout.columns.flatMap(c => c.blocks)) {
      if (b.kind === 'terminal' || b.kind === 'browser')
        menu.push([`block:${b.id}`, b.title || `${b.kind} ${b.target}`, { group: 'Open blocks' }])
    }
  }
  // Its events load once it shows.
  const opening =
    !home && view === 'Workspace' && focused?.kind === 'task'
      ? [...tasks, ...networks.flatMap(n => n.tasks)].find(t => t.id === focused.target)
      : undefined
  const [historyOpen, setHistoryOpen] = useState(false)
  const toggleTheme = () => theme.change({ mode: theme.dark ? 'light' : 'dark' })
  const newTerminal = () =>
    terminalOn &&
    openTerminal(terminalOn.id, {
      cwd: focusedTask?.machineId === terminalOn.id ? `~/.machinefish/worktrees/${focusedTask.id}` : undefined,
    })
  const newBrowser = () => {
    layout.open('browser', '')
    setView('Workspace')
  }
  return (
    <div
      className={[s.app, wide && s.wide, !compact && timeline && s.withTimeline, gitOpen && s.withGit]
        .filter(Boolean)
        .join(' ')}
    >
      {/* On a phone an open chat has a bar of its own. */}
      <header className={s.header} hidden={compact && detail && view === 'Workspace' && !!focused && !requests.length}>
        {compact && detail && (view !== 'Workspace' || !focused) ? (
          <button type="button" onClick={back}>
            <ArrowLeft />
            {view}
          </button>
        ) : (
          <span className={s.brand}>
            <Logo />
            {!compact && 'machinefish'}
          </span>
        )}
        {!compact && (
          <>
            <div className={s.views}>
              {views.map(v => (
                <button type="button" key={v} aria-pressed={v === view} onClick={() => setView(v)}>
                  {v}
                </button>
              ))}
            </div>
            <span className={s.spacer} />
            {!onPhone && window.machinefish && (
              <button type="button" aria-label="New browser" title="New browser" onClick={newBrowser}>
                <Globe />
                <Plus />
              </button>
            )}
            {!onPhone && (
              <button
                type="button"
                aria-label="New terminal"
                title={terminalOn ? `New terminal on ${terminalOn.id}` : 'No machine online'}
                disabled={!terminalOn}
                onClick={newTerminal}
              >
                <SquareTerminal />
                <Plus />
              </button>
            )}
          </>
        )}
        {compact && <span className={s.spacer} />}
        <Listening tasks={tasks} />
        <NeedsYou requests={requests} pairing={onPhone ? [] : pairing} tasks={tasks} />
        {compact ? (
          <Menu
            label="Menu"
            value=""
            trigger={<Ellipsis />}
            options={menu}
            onChange={v => {
              if (v === 'theme') toggleTheme()
              else if (v === 'browser') newBrowser()
              else if (v === 'terminal') newTerminal()
              else if (v === 'timeline') setHistoryOpen(true)
              else if (v.startsWith('block:')) {
                layout.setFocused(v.slice(6))
                setView('Workspace')
              } else {
                setChatsOf(undefined)
                setView(v as View)
              }
            }}
          />
        ) : (
          <>
            <button
              type="button"
              className={s.toggle}
              aria-pressed={timeline}
              onClick={() => setDrawer(timeline ? undefined : 'timeline')}
            >
              <History /> Timeline
            </button>
            {!onPhone && (
              <button
                type="button"
                className={s.toggle}
                aria-pressed={gitOpen}
                onClick={() => setDrawer(gitOpen ? undefined : 'git')}
              >
                <GitGraph /> Git {gitOpen && counts && <span className={s.counts}>{counts}</span>}
              </button>
            )}
            <button type="button" aria-label="Toggle theme" onClick={toggleTheme}>
              <SunMoon />
            </button>
          </>
        )}
      </header>
      {!onPhone && <UpdateNotice />}
      {notice && <output className={`${u.notice} ${u.toast}`}>{notice}</output>}
      <Search
        open={searching}
        onOpenChange={setSearching}
        machines={onPhone ? [] : machines}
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
          requests={requests}
          compact={compact}
          hidden={compact && detail}
          machines={machines}
          networks={networks}
          tasks={tasks}
          settings={settings}
          loaded={loaded}
          self={self}
          opening={opening?.count && opening.from === undefined ? opening.id : undefined}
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
      <main className={s.main} hidden={home}>
        {home ? null : view === 'Workspace' ? (
          layout.columns.length ? (
            <Blocks
              back={compact ? back : undefined}
              requests={requests}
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
          <Machines copies={copiesOf(machines, networks, self).copies} />
        ) : view === 'Plugins' ? (
          <Plugins machines={machines} onRun={(id, command) => openTerminal(id, { command })} />
        ) : view === 'Settings' ? (
          <Settings settings={settings} machines={machines} theme={theme} />
        ) : view === 'Storage' ? (
          <Storage
            machines={machines}
            networks={networks}
            tasks={tasks}
            onOpenTask={(id, network) => {
              layout.open('task', id, { network })
              setView('Workspace')
            }}
          />
        ) : view === 'Ports' ? (
          <Ports
            copies={copiesOf(machines, networks, self).copies}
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
      {(compact ? historyOpen : timeline) && (
        <Timeline
          tasks={tasks}
          onOpen={id => {
            setHistoryOpen(false)
            layout.open('task', id)
            setView('Workspace')
          }}
          onClose={() => (compact ? setHistoryOpen(false) : setDrawer(undefined))}
        />
      )}
      {gitOpen && (
        <Git
          focused={
            gitTask && { machineId: gitTask.machineId, repo: gitTask.repo, task: gitTask.id, network: focused?.network }
          }
          machines={machines}
          networks={networks}
          tasks={tasks}
          onCounts={setCounts}
          onOpen={(id, network) => openChat.current?.(id, network)}
          onStart={startingTask}
          onClose={() => setDrawer(undefined)}
        />
      )}
      {!compact && (
        <UsageBar
          machines={machines}
          shared={networks.flatMap(n => n.machines)}
          tasks={tasks}
          requests={requests}
          spent={spent}
          onOpen={to => {
            setChatsOf(undefined)
            setView(to)
          }}
        />
      )}
    </div>
  )
}
