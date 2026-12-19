import type { Agent } from './AgentLogo'

// Placeholder fleet until the hub is connected (Stage 2).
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
export type Machine = {
  id: string
  os: 'macOS' | 'Linux' | 'Windows'
  online: boolean
  cpu: number[]
  projects: Project[]
}

const cpu = (avg: number) => Array.from({ length: 30 }, (_, i) => avg + Math.sin(i * 1.7) * 8 + Math.cos(i * 0.6) * 5)

export const machines: Machine[] = [
  {
    id: 'macbook',
    os: 'macOS',
    online: true,
    cpu: cpu(34),
    projects: [
      {
        name: 'fleet',
        worktrees: [
          {
            branch: 'feat/machine-sidebar',
            sessions: [
              {
                id: 's1',
                title: 'Build sidebar machine tree',
                agent: 'claude',
                model: 'opus',
                age: '2m',
                status: 'running',
              },
              { id: 's2', title: 'tree-state', agent: 'codex', model: 'codex', age: 'now', status: 'running' },
              { id: 's3', title: 'theme-tokens', agent: 'gemini', model: 'gemini', age: '4m', status: 'needs-you' },
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'gpu-box',
    os: 'Linux',
    online: true,
    cpu: cpu(86),
    projects: [
      {
        name: 'evals',
        worktrees: [
          {
            branch: 'perf/loader',
            sessions: [
              { id: 's4', title: 'Profile data loader', agent: 'codex', model: 'codex', age: '18m', status: 'running' },
              { id: 's5', title: 'pytest -k eval', agent: 'command', model: 'cmd', age: '6m', status: 'done' },
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'win-desktop',
    os: 'Windows',
    online: true,
    cpu: cpu(12),
    projects: [
      {
        name: 'fleet',
        worktrees: [
          {
            branch: 'spike/conpty',
            sessions: [
              {
                id: 's6',
                title: 'Windows ConPTY spike',
                agent: 'claude',
                model: 'opus',
                age: '22m',
                status: 'needs-you',
              },
            ],
          },
        ],
      },
    ],
  },
  { id: 'mac-mini', os: 'macOS', online: false, cpu: [], projects: [] },
]
