import type { MachineState } from '@machinefish/protocol'
import { Plus } from 'lucide-react'
import { useRef } from 'react'
import s from './Dialog.module.css'
import { hub } from './hub'

export function NewTask({ machines, onStart }: { machines: MachineState[]; onStart: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const online = machines.filter(m => m.online)

  function submit(form: FormData) {
    const repo = String(form.get('repo'))
    localStorage.setItem('repo', repo)
    hub.send({ t: 'task.start', machineId: String(form.get('machine')), repo, prompt: String(form.get('prompt')) })
    onStart()
    dialog.current?.close()
  }

  return (
    <>
      <button type="button" onClick={() => dialog.current?.showModal()}>
        <Plus /> Task
      </button>
      <dialog ref={dialog} className={s.dialog} closedby="any">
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
            <input
              name="repo"
              required
              placeholder="~/code/project"
              defaultValue={localStorage.getItem('repo') ?? ''}
            />
          </label>
          <label>
            Prompt
            <textarea name="prompt" required rows={5} />
          </label>
          <footer>
            <button type="button" onClick={() => dialog.current?.close()}>
              Cancel
            </button>
            <button type="submit" className={s.primary} disabled={!online.length}>
              Start
            </button>
          </footer>
        </form>
      </dialog>
    </>
  )
}
