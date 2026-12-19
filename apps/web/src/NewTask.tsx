import type { MachineState } from '@machinefish/protocol'
import { Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import s from './Dialog.module.css'
import { hub } from './hub'
import { ModelOptions } from './ModelOptions'

type Props = { machines: MachineState[]; onStart: () => void }

/** Machine, repository and prompt; Enter starts the task (Shift+Enter for a new line). */
function TaskForm({ machines, onStart, onCancel }: Props & { onCancel?: () => void }) {
  const online = machines.filter(m => m.online)
  const [choice, setChoice] = useState<{ model?: string; effort?: string }>({})

  function submit(form: FormData) {
    const repo = String(form.get('repo'))
    localStorage.setItem('repo', repo)
    hub.send({
      t: 'task.start',
      machineId: String(form.get('machine')),
      repo,
      prompt: String(form.get('prompt')),
      ...choice,
    })
    onStart()
  }

  return (
    <form action={submit} className={s.form}>
      <label>
        Machine
        <select name="machine" required>
          {online.map(m => (
            <option key={m.id}>{m.id}</option>
          ))}
        </select>
      </label>
      <label>
        Repository
        <input name="repo" required placeholder="~/code/project" defaultValue={localStorage.getItem('repo') ?? ''} />
      </label>
      <label>
        Prompt
        <textarea
          name="prompt"
          required
          rows={5}
          placeholder="What should the agent do?"
          onKeyDown={e => {
            if (e.key !== 'Enter' || e.shiftKey) return
            e.preventDefault()
            e.currentTarget.form?.requestSubmit()
          }}
        />
      </label>
      <footer>
        <span className={s.choices}>
          <ModelOptions {...choice} onChange={(model, effort) => setChoice({ model, effort })} />
        </span>
        {onCancel && (
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button type="submit" className={s.primary} disabled={!online.length}>
          Start
        </button>
      </footer>
    </form>
  )
}

/** A compact button for beside a heading; its dialog lives under the body so the surroundings don't style it. */
export function NewTask({ className, ...props }: Props & { className?: string }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const close = () => dialog.current?.close()
  return (
    <>
      <button
        type="button"
        className={className}
        aria-label="New task"
        title="New task"
        onClick={() => dialog.current?.showModal()}
      >
        <Plus />
      </button>
      {createPortal(
        <dialog ref={dialog} className={s.dialog} closedby="any">
          <TaskForm
            {...props}
            onStart={() => {
              props.onStart()
              close()
            }}
            onCancel={close}
          />
        </dialog>,
        document.body,
      )}
    </>
  )
}

/** What an empty workspace shows: ready to start a task. */
export function StartTask(props: Props) {
  const section = useRef<HTMLElement>(null)
  useEffect(() => section.current?.querySelector('textarea')?.focus(), [])
  return (
    <section ref={section} className={s.start}>
      <h2>What should the agents work on?</h2>
      <TaskForm {...props} />
    </section>
  )
}
