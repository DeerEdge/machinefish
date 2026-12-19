// Messages between agent, hub and browser. Type-only for now; validation lands with auth.

export type OS = 'macOS' | 'Linux' | 'Windows'

export type MachineInfo = { id: string; os: OS; arch: string; cpuModel: string; cores: number; memTotal: number }

export type Stats = { cpu: number; memUsed: number }

/** What the hub tells browsers about a machine. `cpu` is recent history, oldest first. */
export type MachineState = MachineInfo & { online: boolean; cpu: number[]; memUsed: number }

export type AgentMessage = { t: 'hello'; machine: MachineInfo } | ({ t: 'stats' } & Stats)

export type ClientMessage = { t: 'snapshot'; machines: MachineState[] } | { t: 'machine'; machine: MachineState }

export const HUB_PORT = 7070
