import type { TaskState } from '@machinefish/protocol'
import { GitBranch, GitPullRequest } from 'lucide-react'
import { modelOf } from './activity'
import { Chat } from './Chat'
import { hub } from './hub'
import s from './TaskView.module.css'

/** The task's chat. `focus`: the chat takes the keyboard as it opens. */
export function TaskView({ task, focus }: { task: TaskState; focus: boolean }) {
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
      </header>
      <Chat task={task} focus={focus} />
    </article>
  )
}
