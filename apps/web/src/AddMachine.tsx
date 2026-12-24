import {
  type Pairing as Check,
  type Join,
  type Nearby,
  PERMISSIONS,
  type Peer,
  type Permission,
  type Settings,
} from '@machinefish/protocol'
import { Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import s from './AddMachine.module.css'
import d from './Dialog.module.css'
import { hub } from './hub'

// Tailscale gives each device an address in 100.64.0.0/10.
const tailscale = (address: string) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(address)
const HIDDEN = '••••••••'
const SETUP = `git clone https://github.com/DeerEdge/machinefish.git
cd machinefish
pnpm install --filter "@machinefish/agent..."
`

/** Text to copy, with the token hidden until the user reveals it. */
function Copyable({ text, token, shown }: { text: string; token: string; shown: boolean }) {
  return (
    <div className={s.copyable}>
      <pre>{shown ? text : text.replaceAll(token, HIDDEN)}</pre>
      <button type="button" onClick={() => navigator.clipboard.writeText(text)}>
        Copy
      </button>
    </div>
  )
}

function PermissionPicker(props: { label: string; value: Permission; onChange: (p: Permission) => void }) {
  return (
    <select
      aria-label={props.label}
      value={props.value === 'share' ? 'both' : props.value}
      onChange={e => props.onChange(e.target.value as Permission)}
    >
      {/* `share` is from before sharing included reading: the same as both. */}
      {Object.entries(PERMISSIONS)
        .filter(([p]) => p !== 'share')
        .map(([p, name]) => (
          <option key={p} value={p}>
            {name}
          </option>
        ))}
    </select>
  )
}

/** This window, showing a joined hub read-only. */
export function viewOf(key: string) {
  const query = new URLSearchParams(location.search)
  query.set('network', key)
  return `?${query}`
}

/** The computers paired with this hub, the hubs it joined and the computers nearby. */
export function usePeers() {
  const [lists, setLists] = useState<{ peers: Peer[]; networks: Peer[]; nearby: Nearby[] }>({
    peers: [],
    networks: [],
    nearby: [],
  })
  useEffect(() => {
    const off = hub.on(msg => {
      if (msg.t === 'peers') setLists(msg)
    })
    hub.send({ t: 'peers' })
    return off
  }, [])
  return lists
}

/** Pairing: with the computers nearby, and with access codes, which this hub makes for other computers and joins the
 * hubs whose codes it's given. */
function Pairing() {
  const [code, setCode] = useState<{ code: string; expires: number }>()
  const lists = usePeers()
  const [entered, setEntered] = useState('')
  const [permission, setPermission] = useState<Permission>('read')
  // `nearby`: pairing with a nearby computer rather than with a code; `confirmed`: the user said the numbers match.
  const [joining, setJoining] = useState<{
    error?: string
    busy?: true
    nearby?: boolean
    waiting?: Check
    confirmed?: true
  }>({})
  useEffect(
    () =>
      hub.on(msg => {
        if (msg.t === 'code') setCode(msg)
        else if (msg.t === 'network.join' && msg.waiting) setJoining(j => ({ ...j, waiting: msg.waiting }))
        else if (msg.t === 'network.join') {
          setJoining(j => ({ nearby: j.nearby, error: msg.error }))
          if (!msg.error) setEntered('')
        }
      }),
    [],
  )
  const nearby = lists.nearby.filter(n => !lists.peers.some(p => p.key === n.key))
  const until = code && new Date(code.expires).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const confirm = (allow: boolean) => {
    if (joining.waiting) hub.send({ t: 'pairing.answer', id: joining.waiting.id, allow })
    setJoining(j => ({ ...j, confirmed: true }))
  }
  const status = joining.error ? (
    <p className={s.error}>{joining.error}</p>
  ) : (
    joining.waiting && (
      <div className={s.check}>
        <p>
          {joining.confirmed ? `Waiting for ${joining.waiting.name}` : `Does ${joining.waiting.name} show this number?`}{' '}
          · check code <strong>{joining.waiting.check}</strong>
        </p>
        {!joining.confirmed && (
          <>
            <button type="button" onClick={() => confirm(false)}>
              Cancel
            </button>
            <button type="button" className={d.primary} onClick={() => confirm(true)}>
              They match
            </button>
          </>
        )}
      </div>
    )
  )

  return (
    <>
      <h3>Nearby</h3>
      <p className={d.muted}>
        Computers on this network with Add machine open. Connect, then allow it on the other computer if it shows the
        same check code: each can then view the other&apos;s machines and agents, read-only.
      </p>
      {nearby.length > 0 ? (
        <ul className={s.peers}>
          {nearby.map(n => (
            <li key={n.key}>
              <span>{n.name}</span>
              <button
                type="button"
                disabled={joining.busy}
                onClick={() => {
                  setJoining({ busy: true, nearby: true })
                  hub.send({ t: 'network.pair', key: n.key })
                }}
              >
                Connect
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className={d.muted}>Open this on the other computer too.</p>
      )}
      {joining.nearby && status}

      <h3>With an access code</h3>
      <p className={d.muted}>
        On a computer with the machinefish app, enter the code under Join a network, then allow it here if both show the
        same check code. It works once, until it expires, and connects the two computers directly, end-to-end encrypted,
        even on different networks. Each can then view the other&apos;s machines and agents, read-only; sharing a
        computer to run on is chosen when joining. Giving it Full trust below lets it act on all your chats, at their
        normal access.
      </p>
      {code && (
        <>
          <Copyable text={code.code} token="" shown />
          <p className={d.muted}>Valid until {until}.</p>
        </>
      )}
      <button type="button" className={s.action} onClick={() => hub.send({ t: 'code' })}>
        Create an access code
      </button>
      {lists.peers.length > 0 && (
        <ul className={s.peers}>
          {lists.peers.map(p => (
            <li key={p.key}>
              <span>{p.name}</span>
              <PermissionPicker
                label={`What ${p.name} may do`}
                value={p.permission}
                onChange={permission => hub.send({ t: 'peer', key: p.key, permission })}
              />
              <button type="button" onClick={() => hub.send({ t: 'peer', key: p.key })}>
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}

      <h3>Join a network</h3>
      <p className={d.muted}>
        Enter the access code another computer&apos;s machinefish made. Both computers can then view each other&apos;s
        machines and agents, read-only; Share also lends it this computer, to run terminals and agents on. Full trust is
        given only by the computer whose chats it opens up.
      </p>
      <form
        className={s.join}
        onSubmit={e => {
          e.preventDefault()
          setJoining({ busy: true })
          hub.send({ t: 'network.join', code: entered, permission })
        }}
      >
        <input aria-label="Access code" placeholder="MF-…" value={entered} onChange={e => setEntered(e.target.value)} />
        <PermissionPicker label="What to do there" value={permission} onChange={setPermission} />
        <button type="submit" className={d.primary} disabled={!entered.trim() || joining.busy}>
          {joining.busy ? 'Joining…' : 'Join'}
        </button>
      </form>
      {!joining.nearby && status}
      {lists.networks.length > 0 && (
        <ul className={s.peers}>
          {lists.networks.map(n => (
            <li key={n.key}>
              <span>
                {n.name} · {PERMISSIONS[n.permission]}
                {n.error && <span className={s.error}>{n.error}</span>}
              </span>
              <a href={viewOf(n.key)}>View</a>
              <button type="button" onClick={() => hub.send({ t: 'network.leave', key: n.key })}>
                Leave
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

/** Connects another computer: with an access code, or by running the agent there with this hub's address and token. */
export function AddMachine({ className, settings }: { className?: string; settings: Settings }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [join, setJoin] = useState<Join>()
  const [shown, setShown] = useState(false)
  const [chosen, setChosen] = useState('')
  useEffect(
    () =>
      hub.on(msg => {
        if (msg.t === 'join') setJoin(msg)
        // A hub that restarted shows this computer nearby again while this is open.
        else if (msg.t === 'snapshot' && dialog.current?.open) hub.send({ t: 'nearby', on: true })
      }),
    [],
  )
  function open() {
    // Addresses change as networks come and go, so ask each time.
    hub.send({ t: 'join' })
    hub.send({ t: 'nearby', on: true })
    dialog.current?.showModal()
  }

  const addresses = join?.addresses.toSorted((a, b) => Number(tailscale(b)) - Number(tailscale(a))) ?? []
  const address = addresses.includes(chosen) ? chosen : addresses[0]
  const url = `ws://${address}:${join?.port}/agent`
  const token = join?.token ?? ''
  const unix = `${SETUP}MACHINEFISH_HUB=${url} MACHINEFISH_TOKEN=${token} node apps/agent/src/index.ts`
  const windows = `${SETUP}$env:MACHINEFISH_HUB = "${url}"; $env:MACHINEFISH_TOKEN = "${token}"; node apps/agent/src/index.ts`

  return (
    <>
      <button type="button" className={className} aria-label="Add a machine" title="Add a machine" onClick={open}>
        <Plus />
      </button>
      {createPortal(
        <dialog
          ref={dialog}
          className={`${d.dialog} ${s.add}`}
          closedby="any"
          onClose={() => {
            setShown(false)
            hub.send({ t: 'nearby', on: false })
          }}
        >
          <div className={d.form}>
            <h2>Add a machine</h2>
            <p className={d.muted}>
              Connect another Mac, Linux or Windows computer: its terminals and agents show up here.
            </p>
            <Pairing />

            <h3>Or run the agent from source</h3>
            <p className={d.muted}>
              On a computer without the app, run the machinefish agent, which connects to this one.
            </p>

            <h3>1. Let other computers connect</h3>
            <label className={d.check}>
              <input
                type="checkbox"
                checked={!!settings.network}
                onChange={e => hub.send({ t: 'settings', settings: { ...settings, network: e.target.checked } })}
              />
              Accept machines from the network
            </label>
            <p className={d.muted}>
              They get in only with the token below. It travels unencrypted, so on a network you don&apos;t fully trust,
              install Tailscale on both computers and use this one&apos;s Tailscale address. Your computer may ask to
              allow incoming connections.
            </p>

            {settings.network && join && (
              <>
                <h3>2. This computer&apos;s address and token</h3>
                {address ? (
                  <label>
                    Address the other computer can reach
                    <select value={address} onChange={e => setChosen(e.target.value)}>
                      {addresses.map(a => (
                        <option key={a} value={a}>
                          {a} ({tailscale(a) ? 'Tailscale' : 'local network'})
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <p className={d.muted}>No network address yet: connect to a network or start Tailscale.</p>
                )}
                <div className={s.copyable}>
                  <pre>{shown ? token : HIDDEN}</pre>
                  <button type="button" onClick={() => setShown(!shown)}>
                    {shown ? 'Hide' : 'Reveal'}
                  </button>
                  <button type="button" onClick={() => navigator.clipboard.writeText(token)}>
                    Copy
                  </button>
                </div>

                {address && (
                  <>
                    <h3>3. On the other computer</h3>
                    <p className={d.muted}>Install git, Node.js 24 or newer and pnpm, then run:</p>
                    <h4>macOS or Linux</h4>
                    <Copyable text={unix} token={token} shown={shown} />
                    <h4>Windows (PowerShell)</h4>
                    <Copyable text={windows} token={token} shown={shown} />
                    <p className={d.muted}>
                      It appears under Machines once it connects. To start it again later, run the last line in the
                      machinefish folder; set MACHINEFISH_MACHINE to give it another name.
                    </p>
                  </>
                )}
              </>
            )}

            <footer>
              <button type="button" className={d.primary} onClick={() => dialog.current?.close()}>
                Done
              </button>
            </footer>
          </div>
        </dialog>,
        document.body,
      )}
    </>
  )
}
