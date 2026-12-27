import { type Branch, CHAT_ACCESS, type ChatAccess, type TaskState } from '@machinefish/protocol'
import { GitBranch, GitMerge, GitPullRequest, Trash2 } from 'lucide-react'
import { useContext, useEffect, useRef } from 'react'
import { count, modelOf } from './activity'
import { Chat } from './Chat'
import { Hub } from './hub'
import s from './TaskView.module.css'
import { useCompact } from './useCompact'

/** Where a task's work is: how far its branch is ahead of what its repository has checked out. */
export function whereIs(b: Branch) {
  const work = [b.ahead && count(b.ahead, 'commit'), b.changes && 'uncommitted changes'].filter(Boolean).join(' and ')
  return work ? `${work} not in ${b.base}` : `all in ${b.base}`
}

/** Merge into the repository's checked-out branch, and Discard; `discard` false where only the orchestrator may. */
export function BranchActions({
  machineId,
  branch,
  discard = true,
}: {
  machineId: string
  branch: Branch
  discard?: boolean
}) {
  const { repo, id, base } = branch
  const hub = useContext(Hub)
  return (
    <>
      <button
        type="button"
        disabled={!branch.ahead && !branch.changes}
        title={`Merge machinefish/${id} into ${base} in ${repo}`}
        onClick={() => hub.send({ t: 'branch.merge', machineId, repo, id })}
      >
        <GitMerge /> Merge into {base}
      </button>
      {discard && (
        <button
          type="button"
          title={`Delete machinefish/${id}${branch.worktree ? ' and its worktree' : ''}`}
          onClick={() =>
            confirm(
              `Delete machinefish/${id} in ${repo}${branch.worktree ? ', its worktree and this chat' : ''}?${branch.ahead || branch.changes ? ` Its ${whereIs(branch)} will be lost.` : ''}`,
            ) && hub.send({ t: 'branch.delete', machineId, repo, id })
          }
        >
          <Trash2 /> {branch.worktree ? 'Discard' : 'Delete'}
        </button>
      )}
    </>
  )
}

/** The task's chat, under where its work is, and its machine's access level unless sandboxed. `focus`: the chat takes
 * the keyboard as it opens. `readOnly`: why this computer may only see it, as another hub's chat. */
export function TaskView({
  task,
  branch,
  access = 'sandboxed',
  focus,
  readOnly,
}: {
  task: TaskState
  branch?: Branch
  access?: ChatAccess
  focus: boolean
  readOnly?: string
}) {
  const hub = useContext(Hub)
  const idle = task.status !== 'running'
  // Its events load as its chat shows, the latest page first (again after a reconnect, as one asked for while
  // disconnected is lost), the one before each time the reader scrolls up to the top, once.
  const asked = useRef<number>(undefined)
  useEffect(() => {
    if (task.from !== undefined) return
    asked.current = undefined
    const ask = () => hub.send({ t: 'task.events', id: task.id })
    ask()
    return hub.on(msg => msg.t === 'snapshot' && ask())
  }, [hub, task.id, task.from])
  const compact = useCompact()
  const older = () => {
    if (!task.more || asked.current === task.from) return
    asked.current = task.from
    hub.send({ t: 'task.events', id: task.id, before: task.from })
  }
  return (
    <article className={s.task}>
      <header className={s.header}>
        <span className={s.meta}>
          <GitBranch />{' '}
          {[
            `machinefish/${task.id}`,
            branch && whereIs(branch),
            modelOf(task),
            access !== 'sandboxed' && CHAT_ACCESS[access][0],
            !compact && task.status,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        {branch && idle && !readOnly && (
          <BranchActions machineId={task.machineId} branch={branch} discard={!task.parentId || task.closed} />
        )}
        <button
          type="button"
          disabled={task.status === 'running' || task.closed || !!readOnly}
          title="Commit the task's changes and open a pull request"
          onClick={() => hub.send({ t: 'task.pr', id: task.id })}
        >
          <GitPullRequest /> Create PR
        </button>
      </header>
      <Chat task={task} focus={focus} readOnly={readOnly} onTop={older} />
    </article>
  )
}
