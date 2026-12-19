import type { TaskState } from '@machinefish/protocol'
import { GitBranch, GitPullRequest, SquareTerminal, X } from 'lucide-react'
import { useState } from 'react'
import { modelOf } from './activity'
import { Chat } from './Chat'
import { hub } from './hub'
import s from './TaskView.module.css'
import { Terminal } from './Terminal'

/** The task's chat, with its shell (in the task's worktree) opened as a pane beside it on demand. `focus`: the chat
 * takes the keyboard as it opens. */
export function TaskView({ task, focus }: { task: TaskState; focus: boolean }) {
  const [terminal, setTerminal] = useState(false)
  const cwd = `~/.machinefish/worktrees/${task.id}`
  return (
    <article className={s.task}>
      <header className={s.header}>
        <span className={s.meta}>
          <GitBranch /> {[`machinefish/${task.id}`, modelOf(task), task.status].filter(Boolean).join(' · ')}
        </span>
        <button
          type="button"
          disabled={task.status === 'running' || task.closed}
          title="Commit the task's changes and open a pull request"
          onClick={() => hub.send({ t: 'task.pr', id: task.id })}
        >
          <GitPullRequest /> Create PR
        </button>
        <button type="button" aria-pressed={terminal} disabled={task.closed} onClick={() => setTerminal(!terminal)}>
          <SquareTerminal /> Terminal
        </button>
      </header>
      <div className={s.panes}>
        <Chat task={task} focus={focus} />
        {terminal && (
          <section className={s.terminal} aria-label="Terminal">
            <header className={s.pane}>
              <SquareTerminal />
              <span className={s.path}>{cwd}</span>
              {/* Unmounting only detaches: the shell keeps running for next time. */}
              <button type="button" aria-label="Close terminal" onClick={() => setTerminal(false)}>
                <X />
              </button>
            </header>
            <Terminal machineId={task.machineId} shellKey={task.id} cwd={cwd} focus />
          </section>
        )}
      </div>
    </article>
  )
}
