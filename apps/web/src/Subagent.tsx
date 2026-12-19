import { findModel, type MachineState, type TaskState } from '@machinefish/protocol'
import { createContext, useContext } from 'react'
import { AgentLogo } from './AgentLogo'
import { type Content, firstLine, MCP, modelOf } from './activity'
import s from './Subagent.module.css'

/** The workspace's tasks and how to open one, so a chat can link the agents it starts, and its machines; `onStart`:
 * the next chat the hub starts opens, as a fork does. */
export const Workspace = createContext<{
  tasks: TaskState[]
  machines: MachineState[]
  open: (id: string) => void
  onStart?: () => void
}>({
  tasks: [],
  machines: [],
  open: () => {},
})

export const STARTS = ['worker', 'verifier', 'orchestrator'].map(role => `${MCP}start_${role}`)

/** An agent an orchestrator started, as a card with its live status that opens its chat. */
export function Subagent({ block, id }: { block: Content; id?: string }) {
  const { tasks, open } = useContext(Workspace)
  const task = tasks.find(t => t.id === id)
  const input = block.input ?? {}
  return (
    <button
      type="button"
      className={s.card}
      disabled={!task}
      title={task ? 'Open its chat' : id ? 'Closed: its chat is gone' : 'Starting'}
      onClick={() => open(String(id))}
    >
      <AgentLogo agent={task?.cli ?? findModel(input.model as string | undefined)?.cli ?? 'claude'} />
      <b>{block.name?.slice(`${MCP}start_`.length)}</b>
      <span className={s.meta}>
        {[(task && modelOf(task)) ?? input.model ?? 'default model', id].filter(Boolean).join(' · ')}
      </span>
      <span className={s.prompt}>{firstLine(task?.prompt ?? input.prompt ?? input.ref)}</span>
      <span className={s.status} data-status={task?.status}>
        {task ? `${task.status}${task.closed ? ' closed' : ''}` : id ? 'closed' : 'starting'}
      </span>
    </button>
  )
}
