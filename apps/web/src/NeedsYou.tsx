import type { Answer, Handshake, Task } from '@machinefish/protocol'
import { ArrowRight, Bell } from 'lucide-react'
import { useEffect, useRef } from 'react'
import s from './Dialog.module.css'
import { hub } from './hub'

/** Handshakes waiting on the user: an orchestrator asking to act on another machine. */
export function NeedsYou({ requests, tasks }: { requests: Handshake[]; tasks: Task[] }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const answer = (id: string, answer: Answer) => hub.send({ t: 'request.answer', id, answer })
  // An agent is blocked until this is answered, so a new request opens the list.
  useEffect(() => {
    if (requests.length) dialog.current?.showModal()
    else dialog.current?.close()
  }, [requests.length])

  return (
    <>
      {/* Only while something waits: the list opens by itself, and this brings it back once closed. */}
      {requests.length > 0 && (
        <button type="button" className={s.alert} onClick={() => dialog.current?.showModal()}>
          <Bell /> {requests.length} need you
        </button>
      )}
      <dialog ref={dialog} className={s.dialog} closedby="any">
        <div className={s.form}>
          {requests.map(r => (
            <section key={r.id} className={s.request}>
              <h3>
                {r.from} <ArrowRight /> {r.to}
              </h3>
              <p>{r.action}</p>
              <p className={s.muted}>
                Asked by {tasks.find(t => t.id === r.taskId)?.prompt.split('\n')[0] ?? 'a terminal'}
              </p>
              <footer>
                <button type="button" onClick={() => answer(r.id, 'deny')}>
                  Deny
                </button>
                <button type="button" onClick={() => answer(r.id, 'once')}>
                  Allow once
                </button>
                <button type="button" className={s.primary} onClick={() => answer(r.id, 'always')}>
                  Always allow {r.from} → {r.to}
                </button>
              </footer>
            </section>
          ))}
        </div>
      </dialog>
    </>
  )
}
