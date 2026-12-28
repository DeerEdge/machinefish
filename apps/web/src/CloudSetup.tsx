import {
  type AccountCommand,
  type Cloud,
  type CloudStep,
  CODEX_GITHUB,
  type GithubCheck,
  type MachineState,
  type StepProgress,
  triggerIn,
} from '@machinefish/protocol'
import { Circle, CircleCheck, LoaderCircle } from 'lucide-react'
import { useCallback, useContext, useEffect, useEffectEvent, useRef, useState } from 'react'
import { AgentLogo } from './AgentLogo'
import c from './CloudSetup.module.css'
import s from './Dialog.module.css'
import { Hub, hub } from './hub'
import p from './Settings.module.css'
import { Terminal } from './Terminal'
import { ownMachine } from './useMachinefish'

const PROMPT =
  'Do the task in the routine-fire-payload block. The machinefish routing rules after it (repository, branch, final commit line) win over anything the task says.'
const ROUTINES = 'https://claude.ai/code/routines'
const WATCH_MS = 10 * 60_000
const CLIS = {
  claude: { name: 'Claude', cli: 'Claude Code', host: 'Anthropic', plan: 'Claude' },
  codex: { name: 'Codex', cli: 'Codex', host: 'OpenAI', plan: 'ChatGPT' },
}
type Provider = keyof typeof CLIS
const STATUS = {
  checking: 'Checking…',
  ready: 'Ready',
  off: 'Not set up',
  busy: 'Setting up…',
  needs: 'Needs you',
}
const app = window.machinefish
export const copy = (text: string) => (app ? app.copy(text) : navigator.clipboard.writeText(text))
const open = (url: string) => (app ? app.openIn(url) : window.open(url, '_blank', 'noopener'))

type Told = Cloud & { error?: string }
/** Each provider's cloud, as the hub last told; never for another computer's hub, which keeps it to its own user. */
export function useCloud() {
  const hub = useContext(Hub)
  const [cloud, setCloud] = useState<Told>()
  useEffect(() => {
    const off = hub.on(msg => {
      if (msg.t === 'cloud') setCloud(msg)
    })
    hub.send({ t: 'cloud' })
    return off
  }, [hub])
  return cloud
}

/** A CLI's own sign-in, until `check` or what it shows tells it's done. */
function SignIn(props: { machineId: string; command: AccountCommand; check: () => void; onConnected: () => void }) {
  const { machineId, command, check, onConnected } = props
  const [key] = useState(() => `cloud:${crypto.randomUUID()}`)
  useEffect(() => {
    const poll = setInterval(check, 3000)
    return () => {
      clearInterval(poll)
      // Signed in, a CLI may still be saving that (gh then sets git up), so it gets a moment to end by itself.
      setTimeout(() => hub.send({ t: 'term.kill', machineId, key }), 10_000)
    }
  }, [check, machineId, key])
  const connects = command === 'claude /web-setup'
  return (
    <>
      <div className={c.terminal}>
        <Terminal
          machineId={machineId}
          shellKey={key}
          command={command}
          focus
          onScreen={text => connects && /^\W*Connected as /m.test(text) && onConnected()}
        />
      </div>
      {/* Where the CLI connects in the browser instead, or it was connected before, nothing here tells. */}
      {connects && (
        <div className={c.actions}>
          <button type="button" className={c.quiet} onClick={onConnected}>
            It&apos;s already connected
          </button>
        </div>
      )}
    </>
  )
}

/** Takes Claude's trigger from what the user copies (the desktop app sees it) or pastes, and saves it once it has the
 * URL and the token; the token alone where one is `set`, as a regenerated one keeps its URL. */
function Trigger({ name, set, error }: { name: string; set?: boolean; error?: string }) {
  const [found, setFound] = useState<ReturnType<typeof triggerIn>>({ url: undefined, token: undefined })
  const [unknown, setUnknown] = useState(false)
  const [watching, setWatching] = useState(!set && !!app)
  function take(text: { url?: string; token?: string }) {
    const [url, token] = [text.url ?? found.url, text.token ?? found.token]
    if (token && (url || set) && hub.send({ t: 'cloud.trigger', url, token })) {
      app?.clearTrigger()
      setFound({ url: undefined, token: undefined })
    } else if (url !== found.url || token !== found.token) setFound({ url, token })
  }
  const look = useEffectEvent(() => app?.readTrigger().then(take))
  const start = useEffectEvent(() => open(ROUTINES))
  useEffect(() => {
    if (!watching) return
    start()
    const poll = setInterval(() => look(), 1000)
    const end = setTimeout(() => setWatching(false), WATCH_MS)
    return () => {
      clearInterval(poll)
      clearTimeout(end)
    }
  }, [watching])
  return (
    <>
      {!set && (
        <>
          <ol className={c.hints}>
            <li>Press New, then Set up manually (not Create with Claude).</li>
            <li>
              Name: {name}{' '}
              <button type="button" className={c.quiet} onClick={() => copy(name)}>
                Copy name
              </button>
            </li>
            <li>
              Instructions: paste them from here{' '}
              <button type="button" className={c.quiet} onClick={() => copy(PROMPT)}>
                Copy instructions
              </button>
            </li>
            <li>Trigger: pick API. Its token is generated when you save.</li>
            <li>Repository: pick one or more.</li>
            <li>
              Advanced settings, Connectors: remove all. Otherwise every account you connected (Gmail, Drive…) is
              included and usable without asking; a worker only needs GitHub.
            </li>
            <li>Press Create.</li>
            <li data-done={!!found.token}>In the API token box, press Copy token. It&apos;s shown only once.</li>
            <li data-done={!!found.url}>Copy the Example request there too, for its URL.</li>
          </ol>
          <div className={c.actions}>
            <button type="button" className={s.primary} onClick={() => open(ROUTINES)}>
              Open claude.ai
            </button>
            {watching && <p>This picks up what you copy.</p>}
          </div>
        </>
      )}
      {!watching && (
        <form
          className={s.form}
          action={form => {
            const text = triggerIn(String(form.get('trigger')))
            setUnknown(!text.url && !text.token)
            take(text)
          }}
        >
          <label>
            {set
              ? 'Replace the token'
              : found.token
                ? 'Now paste the example request'
                : found.url
                  ? 'Now paste the token'
                  : 'Paste the token and the example request, one at a time'}
            <input
              type="password"
              name="trigger"
              autoComplete="off"
              onPaste={e => {
                e.preventDefault()
                const text = triggerIn(e.clipboardData.getData('text'))
                setUnknown(!text.url && !text.token)
                take(text)
              }}
            />
          </label>
        </form>
      )}
      {(unknown || error) && (
        <span role="alert" className={s.error}>
          {unknown ? "That isn't the token (sk-ant-oat…) or the URL (https://api.anthropic.com/…/fire)." : error}
        </span>
      )}
    </>
  )
}

/** Codex's last step, which only a cloud task can tell is done. */
function Connect({ error, busy, onVerify }: { error?: string; busy: boolean; onVerify: () => void }) {
  const show = () => open('https://chatgpt.com/settings/codex-cloud')
  const start = useEffectEvent(show)
  useEffect(() => {
    if (app) start()
  }, [])
  return (
    <>
      {error && (
        <span role="alert" className={s.error}>
          {error === CODEX_GITHUB
            ? "Codex can't reach your repository yet. Create an environment with it in Codex, then verify again."
            : error}
        </span>
      )}
      <div className={c.actions}>
        <button type="button" className={s.primary} disabled={busy} onClick={onVerify}>
          Verify
        </button>
        <button type="button" className={c.quiet} onClick={show}>
          Open Codex settings
        </button>
        <p>Verifying runs one tiny cloud task.</p>
      </div>
    </>
  )
}

type Step = { id: CloudStep | AccountCommand | 'trigger'; label: string; now: string; done?: boolean }

function Card(props: {
  provider: Provider
  machine: MachineState
  repo?: string
  cloud?: Told
  github?: GithubCheck
  check: () => void
  /** The provider being set up, one at a time. */
  active?: Provider
  onActive: (provider?: Provider) => void
}) {
  const { provider, machine, repo, cloud, github, check, onActive } = props
  const { id: machineId, runtimes, accounts } = machine
  const { name, cli, host, plan } = CLIS[provider]
  const claude = provider === 'claude'
  const task = `machinefish worker · ${machineId}`
  const active = props.active === provider
  const [details, setDetails] = useState(false)
  // Nothing tells whether Claude has GitHub connected before the trigger is made, so what was done here is kept.
  const [connected, setConnected] = useState(() => localStorage.getItem('claude-github') === 'on')
  function connect(on: boolean) {
    localStorage.setItem('claude-github', on ? 'on' : 'off')
    setConnected(on)
  }

  // Set up or pushing over SSH, the cloud needs nothing of gh.
  const pushes = github?.push && (!claude || cloud?.claude)
  const steps: Step[] = [
    {
      id: 'gh',
      label: 'Install GitHub CLI',
      now: `Installing GitHub CLI on ${machineId}.`,
      done: pushes || (github && github.gh !== 'missing'),
    },
    {
      id: provider,
      label: `Install ${cli}`,
      now: `Installing ${cli} on ${machineId}.`,
      done: runtimes?.clis.includes(provider),
    },
    {
      id: 'gh auth login --web',
      label: 'Sign in to GitHub',
      now: 'Sign in to GitHub below.',
      done: pushes || github?.gh === 'in',
    },
    {
      id: claude ? 'claude auth login' : 'codex login',
      label: `Sign in to ${name}`,
      now: `Sign in with your ${plan} plan below.`,
      done: accounts?.[provider]?.method === 'subscription',
    },
    ...(claude
      ? ([
          {
            id: 'claude /web-setup',
            label: 'Connect GitHub to Claude',
            now: 'Confirm below to let Claude use your GitHub.',
            done: cloud?.claude || connected,
          },
          {
            id: 'trigger',
            label: 'Create the cloud task',
            now: 'Create one task for this computer on claude.ai, just this once.',
            done: cloud?.claude,
          },
        ] satisfies Step[])
      : ([
          {
            id: 'verify',
            label: 'Connect GitHub to Codex',
            now: 'In Codex, press Create environment, connect GitHub and pick your repositories. Then verify.',
            done: cloud?.codex,
          },
        ] satisfies Step[])),
  ]
  // With its trigger saved, Claude's cloud starts whatever this machine's CLIs tell.
  const set = claude && cloud?.claude
  const known = set || (cloud && github && runtimes && accounts)
  const step = known && !set ? steps.find(i => !i.done) : undefined

  const [work, setWork] = useState<StepProgress & { step: CloudStep }>()
  const start = useCallback(
    (step: CloudStep) => {
      setWork({ step })
      hub.send({ t: 'cloud.step', machineId, step, repo })
    },
    [machineId, repo],
  )
  useEffect(
    () =>
      hub.on(msg => {
        if (msg.t !== 'cloud.step' || msg.machineId !== machineId) return
        setWork(w => (w?.step === msg.step ? msg : w))
        if (msg.progress === undefined && !msg.error) check()
      }),
    [machineId, check],
  )
  const installs = active && (step?.id === 'gh' || step?.id === provider) ? step.id : undefined
  useEffect(() => {
    if (installs) start(installs)
  }, [installs, start])
  const finished = active && known && !step
  useEffect(() => {
    if (finished) onActive()
  }, [finished, onActive])

  // Each step may need more room than the last.
  const card = useRef<HTMLElement>(null)
  const at = active && step?.id
  useEffect(() => {
    if (at) card.current?.scrollIntoView({ block: 'nearest' })
  }, [at])

  const job = work?.step === step?.id ? work : undefined
  const busy = !!job && !job.error
  const status = !known ? 'checking' : !step ? 'ready' : !active ? 'off' : busy || installs ? 'busy' : 'needs'
  const failed = !!installs && !!job?.error
  const list = (
    <ol className={c.steps}>
      {steps.map(i => {
        const current = active && i === step
        return (
          <li key={i.id} aria-current={current ? 'step' : undefined}>
            {i.done ? (
              <CircleCheck className={c.done} aria-label="Done" />
            ) : current && busy ? (
              <LoaderCircle className={c.busy} aria-label="In progress" />
            ) : (
              <Circle aria-label="To do" />
            )}
            {i.label}
            {current && job?.progress && <small>{job.progress}</small>}
          </li>
        )
      })}
    </ol>
  )
  return (
    <section ref={card} className={c.card} aria-label={`${name} cloud`}>
      <div className={c.head}>
        <AgentLogo agent={provider} />
        <div className={c.about}>
          <h3>
            {name} cloud
            <span className={c.pill} data-status={failed ? 'needs' : status} role="status">
              {STATUS[failed ? 'needs' : status]}
              {set && ` · ${task}`}
            </span>
          </h3>
          <p>
            {status === 'ready'
              ? `Cloud chats run on your ${plan} plan.`
              : failed
                ? "That didn't work. Try again, or install it yourself."
                : active && step
                  ? step.now
                  : `Run ${name} chats on ${host}'s computers instead of yours.`}
          </p>
          {claude && (
            <p>
              Its trigger is stored on this computer and used by the chats and workers this computer starts. A paired
              computer sets up its own.
            </p>
          )}
          {set && (
            <p>
              Repositories: add new ones to the task at{' '}
              <a href={ROUTINES} target="_blank" rel="noreferrer">
                claude.ai
              </a>
              .
            </p>
          )}
        </div>
        {status === 'ready' ? (
          <button type="button" className={c.quiet} aria-expanded={details} onClick={() => setDetails(!details)}>
            Details
          </button>
        ) : active ? (
          <button type="button" className={c.quiet} onClick={() => onActive()}>
            Stop
          </button>
        ) : (
          <button
            type="button"
            className={s.primary}
            disabled={!known || !!props.active}
            onClick={() => {
              setWork(undefined)
              onActive(provider)
            }}
          >
            Set up
          </button>
        )}
      </div>
      {active && step && (
        <>
          {list}
          {failed && (
            <div className={c.actions}>
              <button type="button" className={s.primary} onClick={() => start(installs)}>
                Try again
              </button>
              <span role="alert" className={s.error}>
                {job.error}
              </span>
            </div>
          )}
          {step.id === 'trigger' ? (
            <Trigger name={task} error={cloud?.error} />
          ) : step.id === 'verify' ? (
            <Connect error={job?.error} busy={busy} onVerify={() => start('verify')} />
          ) : (
            step.id.includes(' ') && (
              <SignIn
                key={step.id}
                machineId={machineId}
                command={step.id as AccountCommand}
                check={check}
                onConnected={() => connect(true)}
              />
            )
          )}
        </>
      )}
      {status === 'ready' && details && (
        <>
          {list}
          {claude && (
            <>
              <Trigger name={task} set error={cloud?.error} />
              <div className={c.actions}>
                <button
                  type="button"
                  className={c.quiet}
                  onClick={() => {
                    connect(false)
                    hub.send({ t: 'cloud.trigger' })
                  }}
                >
                  Remove trigger
                </button>
              </div>
            </>
          )}
        </>
      )}
    </section>
  )
}

/** Sets each provider's cloud up on this computer: what it can do by itself it does, and it waits for the user on the
 * rest. `added`: the folders in the sidebar, by machine. */
export function CloudSetup({ machines, added }: { machines: MachineState[]; added?: Record<string, string[]> }) {
  const cloud = useCloud()
  const machine = ownMachine(machines)
  const id = machine?.id
  const repo = machine?.repos?.find(r => r.origin)?.path ?? (id && added?.[id]?.[0])
  const [active, setActive] = useState<Provider>()
  const section = useRef<HTMLElement>(null)
  // Linked to as #cloud, or #cloud-<provider> to start its setup; the hash goes, so the next click is a change too.
  useEffect(() => {
    const go = () => {
      const [link, provider] = /^#cloud(?:-(claude|codex))?$/.exec(location.hash) ?? []
      if (!link) return
      history.replaceState(null, '', location.pathname + location.search)
      section.current?.scrollIntoView()
      if (provider) setActive(provider as Provider)
    }
    go()
    window.addEventListener('hashchange', go)
    return () => window.removeEventListener('hashchange', go)
  }, [])
  const [github, setGithub] = useState<GithubCheck>()
  useEffect(() => {
    setGithub(undefined)
    if (!id) return setActive(undefined)
    const off = hub.on(msg => {
      if (msg.t !== 'cloud.check' || msg.machineId !== id) return
      // Only a check with a repository tells whether it takes pushes.
      setGithub(last => (msg.repo ? msg : { gh: msg.gh, push: !!last?.push }))
    })
    hub.send({ t: 'cloud.check', machineId: id, repo })
    return off
  }, [id, repo])
  const check = useCallback(() => id && hub.send({ t: 'cloud.check', machineId: id }), [id])

  return (
    <section ref={section} className={`${s.form} ${p.card}`}>
      <h3>{id ? `Cloud on ${id}` : 'Cloud'}</h3>
      {machine ? (
        <div className={p.pair}>
          {(Object.keys(CLIS) as Provider[]).map(provider => (
            <Card
              key={`${provider} ${id}`}
              {...{ provider, machine, repo, cloud, github, check }}
              active={active}
              onActive={setActive}
            />
          ))}
        </div>
      ) : (
        <span className={s.muted}>No machine connected.</span>
      )}
    </section>
  )
}
