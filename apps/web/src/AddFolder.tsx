import { cloneTarget, DEFAULT_FOLDER, type MachineState, type Settings } from '@machinefish/protocol'
import { FolderDown, FolderOpen, FolderPlus } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import d from './Dialog.module.css'
import { hub } from './hub'
import { FolderBrowser, useFolders } from './NewTask'
import f from './NewTask.module.css'

type Props = { machines: MachineState[]; settings: Settings; clone?: boolean }

/** Clones a repository onto a machine, or (without `clone`) picks a folder already there, and lists it under that
 * machine. */
function FolderForm({ machines, settings, clone, onDone }: Props & { onDone: () => void }) {
  const online = machines.filter(m => m.online)
  const [picked, setPicked] = useState<string>()
  const machine = online.find(m => m.id === picked)?.id ?? online[0]?.id ?? ''
  const [url, setUrl] = useState('')
  const target = cloneTarget(url)
  // A clone goes beside the machine's default folder, which is a repository of its own.
  const [typed, setTyped] = useState<string>()
  const folder =
    typed ?? (clone ? (settings.folders?.[machine] ?? DEFAULT_FOLDER).replace(/\/[^/]*\/?$/, '') || '/' : '')
  const [browsing, setBrowsing] = useState<string>()
  const checked = useFolders()(machine, folder)
  const [cloning, setCloning] = useState<{ url: string; progress?: string; error?: string }>()
  const ids = useId()

  useEffect(() => {
    if (!machine || !folder) return
    const timer = setTimeout(() => hub.send({ t: 'folder', machineId: machine, path: folder }), 300)
    return () => clearTimeout(timer)
  }, [machine, folder])
  // Only this form's clone: another dialog's, or an earlier one's, isn't this one's to follow.
  const sent = cloning?.url
  useEffect(
    () =>
      hub.on(msg => {
        if (msg.t !== 'repo.clone' || msg.machineId !== machine || msg.url !== sent) return
        // Its folder shows under the machine once it's there.
        if (msg.path) return onDone()
        setCloning(c => c && { ...c, progress: msg.progress, error: msg.error })
      }),
    [machine, sent, onDone],
  )

  // The system's picker sees only this computer; any other machine is browsed through its agent.
  async function openFolder() {
    if (browsing !== undefined) return setBrowsing(undefined)
    const native = await window.machinefish?.pickFolder(machine)
    if (!native) setBrowsing(checked?.path ?? '~')
    else if (native.path) setTyped(native.path)
  }

  function submit() {
    if (clone && target) {
      setCloning({ url: target.url })
      hub.send({ t: 'repo.clone', machineId: machine, url: target.url, parent: folder })
    } else if (checked) {
      hub.send({ t: 'folder.add', machineId: machine, path: checked.root ?? checked.path })
      onDone()
    }
  }

  const busy = !!cloning && !cloning.error
  const problem = clone
    ? url.trim() && !target && 'Use an https or ssh URL, user@host:path, or owner/repo on GitHub'
    : checked === null && `No folder ${folder} on ${machine}`
  const note = cloning
    ? (cloning.error ?? cloning.progress ?? 'Cloning…')
    : clone && target && `Clones into ${folder.replace(/\/+$/, '')}/${target.name}`
  return (
    <form action={submit} className={d.form}>
      {clone && (
        <label>
          Repository URL
          <input
            required
            placeholder="https://github.com/owner/repo"
            value={url}
            onChange={e => setUrl(e.target.value)}
            aria-invalid={!!problem}
          />
        </label>
      )}
      <label>
        Machine
        <select
          required
          disabled={busy}
          value={machine}
          onChange={e => {
            setPicked(e.target.value)
            setTyped(undefined)
            setBrowsing(undefined)
          }}
        >
          {online.map(m => (
            <option key={m.id}>{m.id}</option>
          ))}
        </select>
      </label>
      <div className={f.field}>
        <label htmlFor={`${ids}folder`}>{clone ? 'Into folder' : 'Folder'}</label>
        <div className={f.pick}>
          <input
            id={`${ids}folder`}
            required
            placeholder="~/code/project"
            value={folder}
            onChange={e => setTyped(e.target.value)}
            aria-describedby={problem || note ? `${ids}note` : undefined}
          />
          <button type="button" aria-expanded={browsing !== undefined} onClick={openFolder}>
            <FolderOpen /> Open folder…
          </button>
        </div>
        {(problem || note) && (
          <p id={`${ids}note`} className={problem || cloning?.error ? f.problem : f.note}>
            {problem || note}
          </p>
        )}
        {browsing !== undefined && (
          <FolderBrowser
            key={machine}
            machine={machine}
            from={browsing}
            onPick={path => {
              setTyped(path)
              setBrowsing(undefined)
            }}
          />
        )}
      </div>
      <footer>
        <button type="button" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className={d.primary} disabled={busy || !machine || (clone ? !target : !checked)}>
          {clone ? 'Clone' : 'Add'}
        </button>
      </footer>
    </form>
  )
}

/** A sidebar row whose dialog clones a repository (`clone`) or adds a folder, so the folder is listed under its
 * machine before any chat runs in it; the dialog lives under the body so the sidebar doesn't style it. */
export function AddFolder({ className, ...props }: Props & { className: string }) {
  const dialog = useRef<HTMLDialogElement>(null)
  // A fresh form each time it opens.
  const [opened, setOpened] = useState(0)
  const close = useCallback(() => dialog.current?.close(), [])
  return (
    <>
      <button
        type="button"
        className={className}
        onClick={() => {
          setOpened(Date.now())
          dialog.current?.showModal()
        }}
      >
        {props.clone ? <FolderDown /> : <FolderPlus />} {props.clone ? 'Clone repository' : 'Open folder…'}
      </button>
      {createPortal(
        <dialog ref={dialog} className={d.dialog} closedby="any">
          {opened > 0 && <FolderForm key={opened} {...props} onDone={close} />}
        </dialog>,
        document.body,
      )}
    </>
  )
}
