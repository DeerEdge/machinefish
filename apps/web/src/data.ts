import type { MachineState } from '@fleet/protocol'
import type { Agent } from './AgentLogo'

export type Status = 'running' | 'needs-you' | 'done' | 'idle'

export type Session = {
  id: string
  title: string
  agent: Agent | 'command'
  model: string
  age: string
  status: Status
}
export type Worktree = { branch: string; sessions: Session[] }
export type Project = { name: string; worktrees: Worktree[] }
/** Sessions arrive with agent tasks (dogfood step 3); until then machines have no projects. */
export type Machine = MachineState & { projects?: Project[] }
