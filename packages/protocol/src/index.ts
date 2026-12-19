// Messages between agent, hub and browser. Type-only for now; validation lands with auth.

export type OS = 'macOS' | 'Linux' | 'Windows'

export type MachineInfo = { id: string; os: OS; arch: string; cpuModel: string; cores: number; memTotal: number }

export type Stats = { cpu: number; memUsed: number }

/** What the hub tells browsers about a machine. `cpu` is recent history, oldest first. */
export type MachineState = MachineInfo & { online: boolean; cpu: number[]; memUsed: number }

export type Size = { cols: number; rows: number }

/** A headless agent run in its own git worktree on branch `fleet/<id>`. */
export type Task = {
  id: string
  machineId: string
  repo: string
  prompt: string
  status: 'running' | 'done' | 'failed'
}
/** One line of Claude Code's `--output-format stream-json`, passed through untouched, or the hub's
 * `{ type: 'prompt', text }` for each message the user sent. */
export type TaskEvent = { type: string; [key: string]: unknown }
export type TaskState = Task & { events: TaskEvent[] }

/** Agent → hub. */
export type AgentMessage =
  | { t: 'hello'; machine: MachineInfo }
  | ({ t: 'stats' } & Stats)
  | { t: 'term.exit'; stream: number }
  | { t: 'task.event'; id: string; event: TaskEvent }
  | { t: 'task.exit'; id: string; ok: boolean }
  | { t: 'task.diff'; id: string; diff: string; error?: string }

/** Hub → agent. Stream ids are assigned by the hub and unique across the fleet. */
export type HubMessage =
  | ({ t: 'term.open'; stream: number } & Size)
  | ({ t: 'term.resize'; stream: number } & Size)
  | { t: 'term.close'; stream: number }
  | { t: 'task.start'; task: Task }
  | { t: 'task.diff'; id: string }
  | { t: 'task.pr'; task: Task }
  | { t: 'task.send'; id: string; prompt: string }
  | { t: 'task.stop'; id: string }

/** Browser → hub. */
export type ClientRequest =
  | ({ t: 'term.open'; ref: string; machineId: string } & Size)
  | ({ t: 'term.resize'; stream: number } & Size)
  | { t: 'term.close'; stream: number }
  | { t: 'task.start'; machineId: string; repo: string; prompt: string }
  | { t: 'task.diff'; id: string }
  | { t: 'task.pr'; id: string }
  | { t: 'task.send'; id: string; prompt: string }
  | { t: 'task.stop'; id: string }

/** Hub → browser. */
export type ClientMessage =
  | { t: 'snapshot'; machines: MachineState[]; tasks: TaskState[] }
  | { t: 'machine'; machine: MachineState }
  | { t: 'term.opened'; ref: string; stream: number }
  | { t: 'term.exit'; stream: number }
  | { t: 'task'; task: Task }
  | { t: 'task.event'; id: string; event: TaskEvent }
  | { t: 'task.diff'; id: string; diff: string; error?: string }

export const HUB_PORT = 7070

// Terminal bytes travel as binary frames: a 4-byte big-endian stream id, then the payload.
// The hub routes on the id alone and never decodes the payload.
export function frame(stream: number, data: Uint8Array) {
  const out = new Uint8Array(4 + data.length)
  new DataView(out.buffer).setUint32(0, stream)
  out.set(data, 4)
  return out
}

export function unframe(buf: Uint8Array) {
  return { stream: new DataView(buf.buffer, buf.byteOffset).getUint32(0), data: buf.subarray(4) }
}
