import {
  CATALOG,
  CHATS_FOLDER,
  cloudless,
  DEFAULT_FOLDER,
  type Folder,
  findModel,
  type MachineState,
  type Settings,
  type TaskState,
  unavailable,
} from '@machinefish/protocol'
import { FolderOpen, Plus } from 'lucide-react'
import { type ReactNode, useContext, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useCloud } from './CloudSetup'
import s from './Dialog.module.css'
import { setDraft, useDraft } from './drafts'
import { Hub, onPhone } from './hub'
import type { Run } from './Machines'
import { ModelOptions } from './ModelOptions'
import f from './NewTask.module.css'
import { MAC } from './Search'
import { Setup } from './Setup'
import { touchKeyboard } from './useCompact'
import { startingMachine } from './useMachinefish'

/** `onStart`: how many chats were started. */
export type Props = {
  machines: MachineState[]
  tasks: TaskState[]
  settings: Settings
  onStart: (count?: number) => void
}
type Choice = { model?: string; effort?: string; fast?: boolean }
/** Where a machine's "Open folder…" begins: that machine, and the folder its system picker gave, if it has one. */
type Start = { machine: string; folder?: string }

const lastActive = (t: TaskState) => t.last ?? 0
/** The folders a machine's agents worked in, most recent first; a task that failed before its agent started (a
 * mistyped folder, say) doesn't count. */
const recentFolders = (tasks: TaskState[], machine: string) => [
  ...new Set(
    tasks
      .filter(t => t.machineId === machine && t.ran !== undefined)
      .toSorted((a, b) => lastActive(b) - lastActive(a))
      .map(t => t.repo),
  ),
]

/** What agents answered about folders, by machine and path as asked; null when there's no folder there. */
export function useFolders() {
  const [folders, setFolders] = useState<Record<string, Folder | null>>({})
  const hub = useContext(Hub)
  useEffect(
    () =>
      hub.on(msg => {
        if (msg.t === 'folder')
          setFolders(all => ({ ...all, [JSON.stringify([msg.machineId, msg.path])]: msg.folder ?? null }))
      }),
    [hub],
  )
  return (machineId: string, path: string) => folders[JSON.stringify([machineId, path])]
}

/** A machine's folders, browsed through its agent one level at a time from `from`; `onPick` gets the one chosen. */
export function FolderBrowser({
  machine,
  from,
  onPick,
}: {
  machine: string
  from: string
  onPick: (path: string) => void
}) {
  const [browsing, setBrowsing] = useState(from)
  const answer = useFolders()(machine, browsing)
  const hub = useContext(Hub)
  // The open folder stays listed until the next one's answer arrives, so the list doesn't flicker.
  const [listing, setListing] = useState<Folder>()
  useEffect(() => {
    if (answer) setListing(answer)
  }, [answer])
  useEffect(() => {
    hub.send({ t: 'folder', machineId: machine, path: browsing })
  }, [hub, machine, browsing])
  if (!listing) return null
  return (
    <div className={f.browser}>
      <header>
        <span>{listing.path}</span>
        <button type="button" onClick={() => onPick(listing.path)}>
          Use this folder
        </button>
      </header>
      <ul>
        {['..', ...listing.dirs].map(d => (
          <li key={d}>
            <button type="button" onClick={() => setBrowsing(`${listing.path}/${d}`)}>
              {d}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Machine, repository and prompt; Enter starts the task (Shift+Enter for a new line). */
function TaskForm({
  machines,
  tasks,
  settings,
  onStart,
  onCancel,
  start,
}: Props & { onCancel?: () => void; start?: Start }) {
  const online = machines.filter(m => m.online)
  // The default model until one is picked.
  const [picks, setPicks] = useState<Choice>()
  const choice = picks ?? { model: settings.model }
  // A second model to run the same prompt on, in a chat of its own.
  const [rival, setRival] = useState<Choice>()
  const [picked, setPicked] = useState(start?.machine)
  const machine = startingMachine(machines, picked)?.id ?? ''
  const state = online.find(m => m.id === machine)
  // Its runs go to the cloud, started from the folder on that machine.
  const [cloud, setCloud] = useState(false)
  const place = cloud ? 'the cloud' : machine
  const refusal = cloud ? cloudless : unavailable
  // Unset, Claude Code's default, which needs Claude Code there too.
  const model = findModel(choice.model) ?? CATALOG[0]
  const off = state && refusal(model, state)
  const rivalModel = findModel(rival?.model)
  const rivalOff = rivalModel && state && refusal(rivalModel, state)
  // Codex's runs may work, for all its last one tells, so only a Claude run nothing can start is held back; where the
  // machine hasn't told of the repository, it may have a pool of its own.
  const status = useCloud()
  const claude = cloud && [model, rivalModel].some(m => m?.cli === 'claude')
  const labelOf = (id?: string) => findModel(id)?.label ?? 'Default model'
  const recent = recentFolders(tasks, machine)
  // Until one is typed or picked: the machine's default folder, so a task can start with just a prompt.
  const [typed, setTyped] = useState(start?.folder)
  const repo = typed ?? settings.folders?.[machine] ?? DEFAULT_FOLDER
  // Where the folder browser opened, while it's open.
  const [browsing, setBrowsing] = useState(start && !start.folder ? '~' : undefined)
  const checked = useFolders()(machine, repo)
  const hub = useContext(Hub)
  const closeBrowser = () => setBrowsing(undefined)
  const ids = useId()
  const form = useRef<HTMLFormElement>(null)
  // A folder picked already, what's left is the prompt.
  useEffect(() => {
    if (start?.folder) form.current?.querySelector('textarea')?.focus()
  }, [start])

  // Asked once typing pauses; Start waits for the answer, but an agent from before folder checks never answers.
  const [late, setLate] = useState<string>()
  useEffect(() => {
    if (!machine || !repo) return
    const timer = setTimeout(() => hub.send({ t: 'folder', machineId: machine, path: repo }), 300)
    const giveUp = setTimeout(() => setLate(JSON.stringify([machine, repo])), 4300)
    return () => {
      clearTimeout(timer)
      clearTimeout(giveUp)
    }
  }, [hub, machine, repo])
  const unanswered = checked === undefined && late === JSON.stringify([machine, repo])

  // The system's picker sees only this computer; any other machine is browsed through its agent.
  async function openFolder() {
    if (browsing !== undefined) return closeBrowser()
    const native = await window.machinefish?.pickFolder(machine)
    if (!native) setBrowsing(checked?.path ?? '~')
    else if (native.path) setTyped(native.path)
  }

  // The agent creates the default folder and the one for chats on first use; any other must be there.
  const creates = checked === null && (repo === DEFAULT_FOLDER || repo === CHATS_FOLDER)
  const problem =
    checked === null && !creates
      ? `No folder ${repo} on ${machine}; clone it there or pick another`
      : checked?.path === '~' && !checked.git
        ? "Pick a folder in your home folder; machinefish won't make it a git repository"
        : undefined
  const note = unanswered
    ? `Couldn't check this folder on ${machine}; it may run an older machinefish`
    : creates
      ? `No folder ${repo} yet; machinefish will create it`
      : checked?.git === false
        ? 'Not a git repository yet; machinefish will start one with the files here'
        : checked?.empty
          ? 'No commits yet; machinefish will commit the files here first'
          : checked?.root && `Tasks work on the whole repository, ${checked.root}`
  const same = rival && labelOf(rival.model) === labelOf(choice.model)
  const known = state?.repos?.find(r => r.path === (checked?.root ?? checked?.path))
  const triggerless = claude && status?.claude === false && !known?.pool
  const codexless = cloud && status?.codex === false && [model, rivalModel].some(m => m?.cli === 'codex')
  const unset = (cloud && (off || rivalOff)) || triggerless || codexless
  const ready =
    !(triggerless && known) && !problem && !off && !rivalOff && !same && (checked !== undefined || unanswered)

  // A folder's own form keeps its own prompt.
  const draft = start?.folder ? `new:${start.machine}:${start.folder}` : 'new'
  const { text } = useDraft(draft)
  function submit() {
    for (const pick of rival ? [choice, rival] : [choice]) {
      const sent = hub.send({
        t: 'task.start',
        machineId: machine,
        // As the agent resolved it (home as `~`, a subfolder as its repository), so equal folders group as one.
        repo: checked?.root ?? checked?.path ?? repo,
        prompt: text,
        ...pick,
        cloud,
        title: rival && labelOf(pick.model),
      })
      if (!sent) return
    }
    setDraft(draft, { text: '' })
    onStart(rival ? 2 : 1)
  }

  return (
    <form ref={form} action={submit} className={s.form}>
      <label>
        Machine
        <select
          required
          value={cloud ? 'cloud' : machine}
          onChange={e => {
            setCloud(e.target.value === 'cloud')
            if (e.target.value === 'cloud') return
            setPicked(e.target.value)
            setTyped(undefined)
            closeBrowser()
          }}
        >
          {online.map(m => (
            <option key={m.id}>{m.id}</option>
          ))}
          {machine && <option value="cloud">Cloud, from {machine}</option>}
        </select>
      </label>
      <div className={f.field}>
        <label htmlFor={`${ids}repo`}>Repository</label>
        <div className={f.pick}>
          <input
            id={`${ids}repo`}
            required
            placeholder="~/code/project"
            list={`${ids}recent`}
            value={repo}
            onChange={e => setTyped(e.target.value)}
            aria-invalid={!!problem}
            aria-describedby={(problem || note) && `${ids}problem`}
          />
          <button type="button" aria-expanded={browsing !== undefined} onClick={openFolder}>
            <FolderOpen /> Open folder…
          </button>
        </div>
        <datalist id={`${ids}recent`}>
          {recent.map(r => (
            <option key={r} value={r} />
          ))}
        </datalist>
        {(problem || note) && (
          <p id={`${ids}problem`} className={problem ? f.problem : f.note}>
            {problem ?? note}
          </p>
        )}
        {browsing !== undefined && (
          <FolderBrowser
            key={machine}
            machine={machine}
            from={browsing}
            onPick={path => {
              setTyped(path)
              closeBrowser()
            }}
          />
        )}
      </div>
      <label>
        Prompt
        <textarea
          required
          value={text}
          onChange={e => setDraft(draft, { text: e.target.value })}
          rows={5}
          placeholder="What should the agent do?"
          onKeyDown={e => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || touchKeyboard()) return
            e.preventDefault()
            // requestSubmit doesn't wait for Start, so it checks the folder itself.
            if (ready) e.currentTarget.form?.requestSubmit()
          }}
        />
      </label>
      {cloud && (
        <p className={f.note}>
          Cloud chats keep their model and use default effort and speed.
          {claude && !known?.pool && " Claude's trigger sets the model that runs. Follow replies and cancel in Claude."}
          {triggerless && " Claude cloud isn't set up yet."}
          {codexless && " Codex couldn't reach your repository last time."}{' '}
          {!onPhone && unset && (
            <button
              type="button"
              onClick={() => {
                onCancel?.()
                location.hash = 'cloud'
              }}
            >
              Set up
            </button>
          )}
        </p>
      )}
      {off && (
        <p className={f.problem}>
          {labelOf(choice.model)} can&apos;t run on {place}: {off}
        </p>
      )}
      {rivalOff && (
        <p className={f.problem}>
          {rivalModel.label} can&apos;t run on {place}: {rivalOff}
        </p>
      )}
      {same && <p className={f.problem}>Pick a different model to compare with</p>}
      <span className={s.choices}>
        <ModelOptions
          {...choice}
          machine={state}
          onChange={(model, effort, fast) => setPicks({ model, effort, fast })}
        />
      </span>
      <div className={f.compare}>
        <label className={s.check}>
          <input type="checkbox" checked={!!rival} onChange={e => setRival(e.target.checked ? {} : undefined)} />
          Compare with
        </label>
        {rival && (
          <ModelOptions
            {...rival}
            machine={state}
            onChange={(model, effort, fast) => setRival({ model, effort, fast })}
          />
        )}
      </div>
      <footer>
        {onCancel && (
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button type="submit" className={s.primary} disabled={!ready}>
          Start
        </button>
      </footer>
    </form>
  )
}

/** A compact button for beside a heading; its dialog lives under the body so the surroundings don't style it. With
 * `machine`, a fresh form on that machine and `folder`, or a folder there it opens first. `children`: a visible
 * label, beside the icon; `shortcut`: a key that opens it with Cmd (Ctrl elsewhere). */
export function NewTask({
  className,
  machine,
  folder,
  icon,
  shortcut,
  children,
  ...props
}: Props & {
  className?: string
  machine?: string
  folder?: string
  icon?: ReactNode
  shortcut?: string
  children?: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const close = () => dialog.current?.close()
  const [start, setStart] = useState<Start & { opened: number }>()
  async function open() {
    if (machine) {
      const native = folder ? { path: folder } : await window.machinefish?.pickFolder(machine)
      if (native && !native.path) return
      setStart({ machine, folder: native?.path, opened: Date.now() })
    }
    dialog.current?.showModal()
  }
  // Caught before a terminal can take it as its own key, as Search's is.
  useEffect(() => {
    if (!shortcut) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== shortcut || !(MAC ? e.metaKey : e.ctrlKey) || e.shiftKey || e.altKey) return
      e.preventDefault()
      e.stopPropagation()
      open()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })
  const label = folder ? `New chat in ${folder}` : machine ? `Open a folder on ${machine}…` : 'New task'
  return (
    <>
      {/* A visible label names the button itself. */}
      <button
        type="button"
        className={className}
        aria-label={children ? undefined : label}
        title={label}
        onClick={open}
      >
        {icon ?? (machine && !folder ? <FolderOpen /> : <Plus />)}
        {children}
      </button>
      {createPortal(
        <dialog ref={dialog} className={`${s.dialog} ${f.newTask}`} closedby="any">
          {(!machine || start) && (
            <TaskForm
              {...props}
              key={start?.opened}
              start={start}
              onStart={count => {
                props.onStart(count)
                close()
              }}
              onCancel={close}
            />
          )}
        </dialog>,
        document.body,
      )}
    </>
  )
}

/** What an empty workspace shows: ready to start a task, once the machines are set up. */
export function StartTask({ onRun, ...props }: Props & { onRun: Run }) {
  const section = useRef<HTMLElement>(null)
  useEffect(() => section.current?.querySelector('textarea')?.focus(), [])
  return (
    <section ref={section} className={s.start}>
      {!onPhone && <Setup machines={props.machines} onRun={onRun} />}
      <h2>What should the agents work on?</h2>
      <TaskForm {...props} />
    </section>
  )
}
