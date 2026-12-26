import { type Cli, type CloudCommand, interactiveArgs } from '@machinefish/protocol'
import { Cloud } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import s from './Dialog.module.css'

export type Launch = (machine: string, cwd: string, command: CloudCommand, id?: string) => void

type Props = {
  machine: string
  repos: string[]
  cli: Cli
  repo?: string
  resumeId?: string
  onTerminal: Launch
  onClose: () => void
}

export function CloudTerminal({ machine, repos, cli, repo, resumeId, onTerminal, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => dialog.current?.showModal(), [])
  const [action, setAction] = useState<CloudCommand['action']>(resumeId === undefined ? 'start' : 'resume')
  const claude = cli === 'claude'
  const resume = action !== 'start'
  const [problem, setProblem] = useState('')
  function submit(form: FormData) {
    const value = String(form.get('value') ?? '').trim()
    const command = { cli, action, value }
    const args = interactiveArgs(command)
    if (!args)
      return setProblem(
        !claude
          ? 'Enter a valid environment ID.'
          : resume
            ? 'Enter a Claude session ID or claude.ai/code URL.'
            : 'Enter a task without a leading dash.',
      )
    // Keep only the ID from a pasted URL, so Reattach can offer it again.
    if (claude && resume) command.value = args[2]
    onClose()
    onTerminal(machine, String(form.get('repo')), command)
  }
  return createPortal(
    <dialog ref={dialog} className={s.dialog} closedby="any" onClose={onClose}>
      <form action={submit} className={s.form} onChange={() => setProblem('')}>
        <strong className={s.choices}>
          <Cloud /> {claude ? 'Claude cloud session' : 'Codex cloud'} · {machine}
        </strong>
        <label>
          Repository
          <select name="repo" defaultValue={repo} required>
            {repos.map(path => (
              <option key={path}>{path}</option>
            ))}
          </select>
        </label>
        <label>
          Session
          <select value={action} onChange={e => setAction(e.target.value as CloudCommand['action'])}>
            <option value="start">New session</option>
            <option value="resume">Reattach</option>
            {claude && <option value="teleport">Pull local with Teleport</option>}
          </select>
        </label>
        {claude && !resume && (
          <label>
            Task
            <textarea name="value" rows={3} required placeholder="What should Claude work on?" />
          </label>
        )}
        {claude && resume && (
          <label>
            Session ID or URL
            <input name="value" defaultValue={resumeId} placeholder="https://claude.ai/code/session_…" required />
          </label>
        )}
        {!claude && !resume && (
          <label>
            Cloud environment ID (optional)
            <input name="value" placeholder="Choose in Codex" />
          </label>
        )}
        <p className={s.muted}>
          {resume
            ? claude
              ? 'Paste the session from Claude Code.'
              : 'Choose a cloud session in Codex.'
            : 'The cloud clones your current branch from GitHub.'}
        </p>
        {problem && (
          <span role="alert" className={s.error}>
            {problem}
          </span>
        )}
        <footer>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={s.primary}>
            {action === 'resume' ? 'Reattach' : 'Open terminal'}
          </button>
        </footer>
      </form>
    </dialog>,
    document.body,
  )
}
