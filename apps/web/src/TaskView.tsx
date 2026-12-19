import type { TaskEvent, TaskState } from '@fleet/protocol'
import { GitBranch, GitPullRequest } from 'lucide-react'
import { useEffect, useState } from 'react'
import { hub } from './hub'
import s from './TaskView.module.css'

type Line = { kind: 'text' | 'tool' | 'note' | 'error'; text: string }
type Block = { type: string; text?: string; name?: string; input?: Record<string, unknown> }

// Show the one argument that identifies a tool call (the command, the file…), not the whole input.
const summarize = (input: Record<string, unknown> = {}) =>
  String(input.command ?? input.file_path ?? input.pattern ?? input.url ?? JSON.stringify(input)).slice(0, 200)

/** Turns Claude Code stream-json events into readable lines; tool results and bookkeeping are skipped. */
function lines(e: TaskEvent): Line[] {
  if (e.type === 'assistant') {
    const content = (e.message as { content: Block[] }).content
    return content.flatMap((b): Line[] =>
      b.type === 'text' && b.text
        ? [{ kind: 'text', text: b.text }]
        : b.type === 'tool_use'
          ? [{ kind: 'tool', text: `${b.name} ${summarize(b.input)}` }]
          : [],
    )
  }
  if (e.type === 'system' && e.subtype === 'init') return [{ kind: 'note', text: `Started in ${e.cwd}` }]
  if (e.type === 'result') {
    const cost = typeof e.total_cost_usd === 'number' ? ` · $${e.total_cost_usd.toFixed(2)}` : ''
    return [{ kind: e.is_error ? 'error' : 'note', text: `${e.subtype}${cost}` }]
  }
  if (e.type === 'error') return [{ kind: 'error', text: String(e.message) }]
  if (e.type === 'pr') return [{ kind: 'note', text: `Opened ${e.url}` }]
  return []
}

// Colour diff lines by their first character; numbering them gives each a stable key.
const diffRows = (diff: string) =>
  diff.split('\n').map((text, n) => ({ n, text, kind: { '+': s.added, '-': s.removed, '@': s.hunk }[text[0]] }))

// Create PR lives here so the changes that will be committed are on screen when it's clicked.
function Diff({ task, onCreatePr }: { task: TaskState; onCreatePr: () => void }) {
  const [diff, setDiff] = useState<{ diff: string; error?: string }>()
  useEffect(
    () =>
      hub.on(msg => {
        if (msg.t === 'task.diff' && msg.id === task.id) setDiff(msg)
      }),
    [task.id],
  )
  useEffect(() => {
    if (!hub.send({ t: 'task.diff', id: task.id })) setDiff({ diff: '', error: 'Not connected to the hub.' })
  }, [task.id])
  if (!diff) return <p className={s.note}>Loading diff…</p>
  if (diff.error) return <p className={s.error}>{diff.error}</p>
  if (!diff.diff) return <p className={s.note}>No changes.</p>
  return (
    <>
      <button type="button" className={s.pr} disabled={task.status === 'running'} onClick={onCreatePr}>
        <GitPullRequest /> Create PR
      </button>
      <pre className={s.diff}>
        {diffRows(diff.diff).map(r => (
          <span key={r.n} className={r.kind}>
            {r.text}
            {'\n'}
          </span>
        ))}
      </pre>
    </>
  )
}

export function TaskView({ task }: { task: TaskState }) {
  const [tab, setTab] = useState<'Activity' | 'Diff'>('Activity')
  return (
    <article className={s.task}>
      <header className={s.header}>
        <h1>{task.prompt}</h1>
        <span className={s.meta}>
          <GitBranch /> fleet/{task.id} · {task.machineId} · {task.status}
        </span>
        <nav className={s.actions}>
          {(['Activity', 'Diff'] as const).map(t => (
            <button type="button" key={t} aria-pressed={t === tab} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
        </nav>
      </header>
      {tab === 'Diff' && (
        <Diff
          task={task}
          onCreatePr={() => {
            hub.send({ t: 'task.pr', id: task.id })
            setTab('Activity')
          }}
        />
      )}
      {tab === 'Activity' &&
        task.events.flatMap(e =>
          lines(e).map(l => (
            <p key={`${e.uuid}${l.text}`} className={s[l.kind]}>
              {l.text}
            </p>
          )),
        )}
    </article>
  )
}
