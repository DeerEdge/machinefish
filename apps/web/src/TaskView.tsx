import type { TaskState } from '@machinefish/protocol'
import { GitBranch, GitPullRequest } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Chat } from './Chat'
import { hub } from './hub'
import s from './TaskView.module.css'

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
  const [tab, setTab] = useState<'Chat' | 'Diff'>('Chat')
  return (
    <article className={s.task}>
      <header className={s.header}>
        <span className={s.meta}>
          <GitBranch /> machinefish/{task.id} · {task.machineId} · {task.status}
        </span>
        <nav className={s.actions}>
          {(['Chat', 'Diff'] as const).map(t => (
            <button type="button" key={t} aria-pressed={t === tab} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
        </nav>
      </header>
      {tab === 'Diff' ? (
        <div className={s.scroll}>
          <Diff
            task={task}
            onCreatePr={() => {
              hub.send({ t: 'task.pr', id: task.id })
              setTab('Chat')
            }}
          />
        </div>
      ) : (
        <Chat task={task} />
      )}
    </article>
  )
}
