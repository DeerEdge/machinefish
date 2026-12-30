import type { ClientMessage } from '@machinefish/protocol'
import { useContext, useEffect, useState } from 'react'
import { encode } from 'uqr'
import { copy } from './CloudSetup'
import s from './Dialog.module.css'
import { hub } from './hub'
import c from './Phone.module.css'
import p from './Settings.module.css'
import { ago } from './Timeline'
import { Now } from './useMachinefish'

const DOWNLOAD = 'https://tailscale.com/download'

function QrCode({ text }: { text: string }) {
  // Scanners need the four modules of blank border.
  const { size, data } = encode(text, { border: 4 })
  const path = data.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ''))).join('')
  return (
    <svg className={c.qr} viewBox={`0 0 ${size} ${size}`} role="img" aria-label="QR code that pairs a phone">
      <path d={path} />
    </svg>
  )
}

/** Turns on opening machinefish on the user's phones over their Tailscale network, and pairs and removes them. */
export function Phone() {
  const now = useContext(Now)
  const [state, setState] = useState<Extract<ClientMessage, { t: 'phone' }>>()
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState('')
  useEffect(() => {
    const off = hub.on(msg => {
      if (msg.t !== 'phone') return
      setState(msg)
      setBusy(false)
    })
    hub.send({ t: 'phone' })
    return off
  }, [])
  const turn = (on: boolean) => setBusy(hub.send({ t: 'phone.turn', on }))
  const { on, tailscale, code } = state ?? {}
  return (
    <section className={`${s.form} ${p.card}`}>
      <h3>Phone</h3>
      <p className={s.muted}>
        Use machinefish on your phone. It&apos;s private to your Tailscale network: sign in to the same Tailscale
        account on both devices, and keep this computer awake.
      </p>
      {!state && <span className={s.muted}>Checking Tailscale…</span>}
      {tailscale === 'missing' && (
        <p>
          Install{' '}
          <a href={DOWNLOAD} target="_blank" rel="noreferrer">
            Tailscale
          </a>{' '}
          on this computer and your phone first.
        </p>
      )}
      {tailscale === 'stopped' && <p>Open Tailscale on this computer, sign in and connect.</p>}
      {state?.error && (
        <span role="alert" className={s.error}>
          {state.error}{' '}
          {state.enable && (
            <a href={state.enable} target="_blank" rel="noreferrer">
              Turn it on in Tailscale
            </a>
          )}
        </span>
      )}
      {on && code && (
        <div className={c.code}>
          <QrCode text={code.link} />
          <div className={s.form}>
            <span>Scan this with your phone&apos;s camera, or open the link there.</span>
            <code className={c.link}>{code.link}</code>
            <span className={s.muted}>
              Pairs one phone, until{' '}
              {new Date(code.expires).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. Don&apos;t share
              it: a paired phone can run agents here.
            </span>
            <footer>
              <button
                type="button"
                className={s.slim}
                onClick={async () => {
                  await copy(code.link)
                  setCopied(code.link)
                }}
              >
                {copied === code.link ? 'Copied' : 'Copy link'}
              </button>
            </footer>
          </div>
        </div>
      )}
      {on && state && state.phones.length > 0 && (
        <ul className={c.phones}>
          {state.phones.map(({ id, name, seen }) => (
            <li key={id} className={p.row}>
              <span>
                {name}
                <small>{seen ? `Last seen ${ago(seen, now)}` : 'Not opened yet'}</small>
              </span>
              <button
                type="button"
                className={s.slim}
                aria-label={`Remove ${name}`}
                onClick={() => hub.send({ t: 'phone.remove', id })}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <footer>
        {on ? (
          <>
            <button type="button" className={s.slim} disabled={busy} onClick={() => turn(false)}>
              Turn off
            </button>
            <button type="button" className={s.primary} disabled={busy} onClick={() => hub.send({ t: 'phone.code' })}>
              Add phone
            </button>
          </>
        ) : (
          state && (
            <>
              {tailscale && (
                <button type="button" className={s.slim} onClick={() => hub.send({ t: 'phone' })}>
                  Check again
                </button>
              )}
              <button type="button" className={s.primary} disabled={busy || !!tailscale} onClick={() => turn(true)}>
                {busy ? 'Turning on…' : 'Turn on'}
              </button>
            </>
          )
        )}
      </footer>
    </section>
  )
}
