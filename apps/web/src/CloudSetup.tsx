import {
  type AccountCommand,
  type Cloud,
  CODEX_GITHUB,
  type GithubCheck,
  type MachineState,
} from '@machinefish/protocol'
import { Circle, CircleCheck } from 'lucide-react'
import { type ReactNode, useCallback, useContext, useEffect, useState } from 'react'
import c from './CloudSetup.module.css'
import s from './Dialog.module.css'
import { Hub, hub } from './hub'
import type { Run } from './Machines'

const PROMPT =
  'Do the task in the routine-fire-payload block. The machinefish routing rules after it (repository, branch, final commit line) win over anything the task says.'

/** Each provider's cloud, as the hub last told; never for another computer's hub, which keeps it to its own user. */
export function useCloud() {
  const hub = useContext(Hub)
  const [cloud, setCloud] = useState<Cloud & { error?: string }>()
  useEffect(() => {
    const off = hub.on(msg => {
      if (msg.t === 'cloud') setCloud(msg)
    })
    hub.send({ t: 'cloud' })
    return off
  }, [hub])
  return cloud
}

/** `done`: unset while there's no telling. */
function Step({
  done,
  title,
  detail,
  children,
}: {
  done?: boolean
  title: string
  detail: string
  children?: ReactNode
}) {
  return (
    <li data-done={!!done}>
      {done ? <CircleCheck aria-label="Done" /> : <Circle aria-label="To do" />}
      <span className={c.what}>
        {title}
        <small>{detail}</small>
      </span>
      {children}
    </li>
  )
}

const Open = ({ url, children }: { url: string; children: string }) => (
  <a href={url} target="_blank" rel="noreferrer">
    {children}
  </a>
)

/** Takes the trigger's Fire URL and token out of whatever is pasted, together or one after the other, and saves them
 * once it has both; the token alone where a trigger is set, as a regenerated one keeps its URL. */
function TriggerBox({ cloud }: { cloud?: Cloud & { error?: string } }) {
  const [found, setFound] = useState<{ url?: string; token?: string }>({})
  const [unknown, setUnknown] = useState(false)
  function take(text: string) {
    const url = /https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_\w+\/fire/.exec(text)?.[0] ?? found.url
    const token = /sk-ant-oat[\w-]+/.exec(text)?.[0] ?? found.token
    setUnknown(url === found.url && token === found.token)
    const ready = token && (url || cloud?.claude)
    if (ready) hub.send({ t: 'cloud.trigger', url, token })
    setFound(ready ? {} : { url, token })
  }
  const label = found.url
    ? 'Got the Fire URL; now paste the token'
    : found.token
      ? 'Got the token; now paste the Fire URL'
      : cloud?.claude
        ? 'Paste a new token, or another Fire URL and its token'
        : 'Paste the Fire URL and token, together or one at a time'
  return (
    <form action={form => take(String(form.get('trigger')))} className={s.form}>
      <label>
        {label}
        <span className={c.paste}>
          <input
            type="password"
            name="trigger"
            autoComplete="off"
            onPaste={e => {
              e.preventDefault()
              take(e.clipboardData.getData('text'))
            }}
          />
          {cloud?.claude && (
            <button type="button" onClick={() => hub.send({ t: 'cloud.trigger' })}>
              Remove trigger
            </button>
          )}
        </span>
      </label>
      {(unknown || cloud?.error) && (
        <span role="alert" className={s.error}>
          {unknown ? `That has no Fire URL (https://api.anthropic.com/…/fire) or token (sk-ant-oat…)` : cloud?.error}
        </span>
      )}
      <span className={s.muted}>
        The token stays on this computer, and paired computers can&apos;t use it. It&apos;s checked on first use, as
        trying it starts a session.
      </span>
    </form>
  )
}

/** What cloud chats need, each step with its status as the CLIs and past runs tell it, and what does it. */
export function CloudSetup({ machines, onRun }: { machines: MachineState[]; onRun: Run }) {
  const cloud = useCloud()
  const own = machines.filter(m => m.online && !m.peer)
  const [picked, setPicked] = useState<{ machine?: string; repo?: string }>({})
  const machine = own.find(m => m.id === picked.machine) ?? own[0]
  const repos = machine?.repos ?? []
  const repo = repos.find(r => r.path === picked.repo) ?? repos.find(r => r.origin) ?? repos[0]
  const [id, path] = [machine?.id, repo?.path]
  const [github, setGithub] = useState<GithubCheck>()
  const check = useCallback(() => {
    setGithub(undefined)
    hub.send({ t: 'cloud' })
    if (id) hub.send({ t: 'cloud.check', machineId: id, repo: path })
  }, [id, path])
  useEffect(() => {
    const off = hub.on(msg => {
      if (msg.t === 'cloud.check' && msg.machineId === id && msg.repo === path) setGithub(msg)
    })
    check()
    return off
  }, [id, path, check])
  const run = (command: AccountCommand, label: string, disabled = false) => (
    <button type="button" disabled={!machine || disabled} onClick={() => machine && onRun(machine.id, command)}>
      {label}
    </button>
  )
  const { claude, codex } = machine?.accounts ?? {}
  const signedIn = { claude: claude?.method === 'subscription', codex: codex?.method === 'subscription' }
  const account = (cli: 'claude' | 'codex', plan: string) =>
    signedIn[cli]
      ? 'Signed in'
      : !machine?.accounts?.[cli]
        ? `Not installed on ${id ?? 'this machine'}`
        : `Needs your ${plan} subscription`

  return (
    <section id="cloud" className={`${s.form} ${c.cloud}`}>
      <h2>Cloud</h2>
      <p className={s.muted}>Once per account, then cloud chats and workers need no setup.</p>
      {own.length > 1 && (
        <label>
          Machine
          <select value={id} onChange={e => setPicked({ machine: e.target.value })}>
            {own.map(m => (
              <option key={m.id}>{m.id}</option>
            ))}
          </select>
        </label>
      )}
      {repos.length > 1 && (
        <label>
          Repository to check
          <select value={path} onChange={e => setPicked({ machine: id, repo: e.target.value })}>
            {repos.map(r => (
              <option key={r.path}>{r.path}</option>
            ))}
          </select>
        </label>
      )}

      <h3>GitHub</h3>
      <ul className={c.steps}>
        <Step
          done={github?.gh === 'in'}
          title="Sign in to GitHub"
          detail={
            !github
              ? 'Checking…'
              : { in: 'Signed in', out: 'Not signed in', missing: 'GitHub CLI (gh) not installed' }[github.gh]
          }
        >
          {github?.gh === 'out' && run('gh auth login --web', 'Sign in to GitHub')}
          {github?.gh === 'missing' && <Open url="https://cli.github.com">Install gh</Open>}
        </Step>
        <Step
          done={github?.push}
          title={`Push branches${repo?.origin ? ` to ${repo.origin}` : ''}`}
          detail={
            !path
              ? 'Open a repository first'
              : !github
                ? 'Checking…'
                : github.push
                  ? 'Works'
                  : github.origin
                    ? `${id} can't push to it: sign in to an account that can`
                    : `${path} has no origin on GitHub`
          }
        >
          <button type="button" onClick={check}>
            Check
          </button>
        </Step>
      </ul>

      <h3>Claude</h3>
      <ul className={c.steps}>
        <Step done={signedIn.claude} title="Sign in" detail={account('claude', 'Claude')}>
          {claude && !signedIn.claude && run('claude auth login', 'Sign in')}
        </Step>
        <Step
          done={cloud?.claudeRan}
          title="Connect GitHub to Claude"
          detail={
            cloud?.claudeRan
              ? 'Works'
              : 'Runs /web-setup, which sends your gh token to Anthropic once you confirm there. Shows as done after a first cloud run'
          }
        >
          {run('claude /web-setup', 'Connect', !signedIn.claude)}
        </Step>
        <Step
          done={cloud?.claude}
          title="Create trigger"
          detail={
            cloud?.claude
              ? 'Set'
              : 'Create a scheduled task with your repositories, the model to run and the prompt below. Edit it to add an API trigger, then generate its token'
          }
        >
          <button type="button" onClick={() => navigator.clipboard.writeText(PROMPT)}>
            Copy prompt
          </button>
          <Open url="https://claude.ai/code/routines">Open</Open>
        </Step>
      </ul>
      <q className={s.muted}>{PROMPT}</q>
      <TriggerBox cloud={cloud} />

      <h3>Codex</h3>
      <ul className={c.steps}>
        <Step done={signedIn.codex} title="Sign in" detail={account('codex', 'ChatGPT')}>
          {codex && !signedIn.codex && run('codex login', 'Sign in')}
        </Step>
        <Step
          done={cloud?.codex}
          title="Connect GitHub to Codex"
          detail={
            cloud?.codex
              ? 'Works'
              : cloud?.codex === false
                ? `Last run: ${CODEX_GITHUB}`
                : "Shows as done after a first cloud run; one that can't reach your repository says so here"
          }
        >
          <button type="button" onClick={check}>
            Check
          </button>
          <Open url="https://chatgpt.com/codex">Open</Open>
        </Step>
      </ul>
    </section>
  )
}
