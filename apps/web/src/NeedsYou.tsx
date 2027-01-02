import type { Answer, Handshake, Pairing, PhoneAccess, Task } from '@machinefish/protocol'
import { ArrowRight, Bell } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import s from './Dialog.module.css'
import { hub, onPhone } from './hub'
import { spaced } from './PairPhone'
import c from './Phone.module.css'

/** Handshakes waiting on the user: an orchestrator asking to act on another machine, or a computer or phone asking to
 * pair. */
export function NeedsYou(props: { requests: Handshake[]; pairing: Pairing[]; tasks: Task[] }) {
  const { requests, pairing, tasks } = props
  const dialog = useRef<HTMLDialogElement>(null)
  const answer = (id: string, answer: Answer) => hub.send({ t: 'request.answer', id, answer })
  const [phone, setPhone] = useState<PhoneAccess['asking']>()
  useEffect(() => hub.on(msg => msg.t === 'phone' && setPhone(msg.asking)), [])
  const allow = (check: string, allow: boolean) => hub.send({ t: 'phone.answer', check, allow })
  const waiting = requests.length + pairing.length + (phone ? 1 : 0)
  // An agent or the other computer waits until this is answered, so a new request opens the list.
  useEffect(() => {
    if (waiting) dialog.current?.showModal()
    else dialog.current?.close()
  }, [waiting])

  return (
    <>
      {/* Only while something waits: the list opens by itself, and this brings it back once closed. */}
      {waiting > 0 && (
        <button type="button" className={s.alert} onClick={() => dialog.current?.showModal()}>
          <Bell /> {waiting} {waiting === 1 ? 'needs' : 'need'} you
        </button>
      )}
      <dialog ref={dialog} className={s.dialog} closedby="any">
        <div className={s.form}>
          {phone && (
            <section className={s.request}>
              <h3>{phone.name} wants to open this computer</h3>
              <p className={c.check}>{spaced(phone.check)}</p>
              <p className={s.muted}>
                Allow it only if it&apos;s your phone and shows the same number. It can then run agents here.
              </p>
              <footer>
                <button type="button" onClick={() => allow(phone.check, false)}>
                  Deny
                </button>
                <button type="button" className={s.primary} onClick={() => allow(phone.check, true)}>
                  Allow
                </button>
              </footer>
            </section>
          )}
          {pairing.map(p => (
            <section key={p.id} className={s.request}>
              <h3>{p.name} wants to pair</h3>
              <p>Check code {p.check}</p>
              <p className={s.muted}>
                Check that {p.name} shows the same number, and allow only if it does; it confirms there too.
              </p>
              <footer>
                <button type="button" onClick={() => hub.send({ t: 'pairing.answer', id: p.id, allow: false })}>
                  Deny
                </button>
                <button
                  type="button"
                  className={s.primary}
                  onClick={() => hub.send({ t: 'pairing.answer', id: p.id, allow: true })}
                >
                  Allow
                </button>
              </footer>
            </section>
          ))}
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
                <button type="button" className={onPhone ? s.primary : undefined} onClick={() => answer(r.id, 'once')}>
                  Allow once
                </button>
                {!onPhone && (
                  <button type="button" className={s.primary} onClick={() => answer(r.id, 'always')}>
                    Always allow {r.repo ? `${r.repo} on ${r.to}` : `${r.from} → ${r.to}`}
                  </button>
                )}
              </footer>
            </section>
          ))}
        </div>
      </dialog>
    </>
  )
}
