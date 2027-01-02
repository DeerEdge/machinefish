import type { ClientMessage, PhoneAccess } from '@machinefish/protocol'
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

/** A new code would show below the fold. */
const reveal = (e: HTMLElement | null) => e?.scrollIntoView({ block: 'nearest' })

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

/** Turns on opening machinefish on the user's phones, from anywhere or over their Tailscale network, and pairs and
 * removes them. */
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
  const turn = (on: boolean, way?: PhoneAccess['way']) => setBusy(hub.send({ t: 'phone.turn', on, way }))
  const { on, way, tailscale, code, starting, error } = state ?? {}
  return (
    <section className={`${s.form} ${p.card}`}>
      <h3>Phone</h3>
      <p className={s.muted}>
        {!on
          ? 'Use machinefish on your phone, wherever you are. Scan a code and allow the phone here once; only phones you allowed get in, and you can remove them here. It goes through a free Cloudflare tunnel, which decrypts it on the way. Or keep it private to your own Tailscale network.'
          : way === 'anywhere'
            ? 'On: phones you allowed here can open machinefish from anywhere, while this computer is awake and online.'
            : 'On: phones you allowed here can open machinefish while on your Tailscale network and this computer is awake.'}
      </p>
      {tailscale === 'missing' && (
        <p>
          For that, install{' '}
          <a href={DOWNLOAD} target="_blank" rel="noreferrer">
            Tailscale
          </a>{' '}
          on this computer and your phone first.
        </p>
      )}
      {tailscale === 'stopped' && <p>Open Tailscale on this computer, sign in and connect.</p>}
      {error ? (
        <span role="alert" className={s.error}>
          {error}{' '}
          {state?.enable && (
            <a href={state.enable} target="_blank" rel="noreferrer">
              Turn it on in Tailscale
            </a>
          )}
        </span>
      ) : (
        on && starting && <span className={s.muted}>Getting an address… The first time takes a minute.</span>
      )}
      {on && code && (
        <div ref={reveal} className={c.code}>
          <QrCode text={code.link} />
          <div className={s.form}>
            <span>Scan this with your phone&apos;s camera, or open the link there, then press Allow here.</span>
            <code className={c.link}>{code.link}</code>
            <span className={s.muted}>
              For one phone, until{' '}
              {new Date(code.expires).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
              . A phone you allow can run agents here.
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
            <button
              type="button"
              className={s.primary}
              disabled={busy || starting}
              onClick={() => hub.send({ t: 'phone.code' })}
            >
              Add phone
            </button>
          </>
        ) : (
          state && (
            <>
              <button type="button" className={s.slim} disabled={busy} onClick={() => turn(true, 'tailscale')}>
                Use Tailscale
              </button>
              <button type="button" className={s.primary} disabled={busy} onClick={() => turn(true, 'anywhere')}>
                {busy ? 'Turning on…' : 'Turn on'}
              </button>
            </>
          )
        )}
      </footer>
    </section>
  )
}
