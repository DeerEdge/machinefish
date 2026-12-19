import type { Task, TaskState } from '@machinefish/protocol'
import { createContext, useContext, useState } from 'react'
import { AgentLogo } from './AgentLogo'
import { type Content, firstLine, MCP } from './activity'
import s from './Subagent.module.css'

/** The workspace's tasks and how to open one, so a chat can link the agents it starts. */
export const Workspace = createContext<{ tasks: TaskState[]; open: (id: string) => void }>({
  tasks: [],
  open: () => {},
})

export const STARTS = ['worker', 'verifier', 'orchestrator'].map(role => `${MCP}start_${role}`)

/** An agent an orchestrator started, as a card with its live status that opens its chat. */
export function Subagent({ block, id }: { block: Content; id?: string }) {
  const { tasks, open } = useContext(Workspace)
  const task = tasks.find(t => t.id === id)
  // The hub forgets the agents an orchestrator's wait closes, so their last status is kept here.
  const [last, setLast] = useState<Task['status']>()
  if (task && task.status !== last) setLast(task.status)
  const input = block.input ?? {}
  return (
    <button
      type="button"
      className={s.card}
      disabled={!task}
      title={task ? 'Open its chat' : id ? 'Closed: its chat is gone' : 'Starting'}
      onClick={() => open(String(id))}
    >
      <AgentLogo agent={task?.cli ?? (input.agent === 'codex' ? 'codex' : 'claude')} />
      <b>{block.name?.slice(`${MCP}start_`.length)}</b>
      <span className={s.meta}>{[task?.model ?? input.model ?? 'default model', id].filter(Boolean).join(' · ')}</span>
      <span className={s.prompt}>{firstLine(task?.prompt ?? input.prompt ?? input.ref)}</span>
      <span className={s.status} data-status={task?.status ?? last}>
        {task?.status ?? (id ? `${last ?? ''} closed`.trim() : 'starting')}
      </span>
    </button>
  )
}
