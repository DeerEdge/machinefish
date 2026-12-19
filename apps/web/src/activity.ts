import type { TaskEvent, TaskState } from '@machinefish/protocol'

export type Content = {
  type: string
  id?: string
  text?: string
  name?: string
  input?: Record<string, unknown>
  tool_use_id?: string
  content?: string | { text?: string }[]
  is_error?: boolean
}

/** The hub's tools, as orchestrators see them. */
export const MCP = 'mcp__machinefish__'

export const contentOf = (e: TaskEvent) =>
  ((e.message as { content?: Content[] } | undefined)?.content ?? []) as Content[]
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
export const firstLine = (v: unknown) => String(v ?? '').split('\n')[0]
/** The model its last run used, as the run's init event names it (an alias or the default leaves it unsaid), else the
 * one picked for it. */
export function modelOf(task: TaskState) {
  const used = task.events.findLast(e => e.type === 'system' && e.subtype === 'init')?.model
  return typeof used === 'string' ? used : task.model
}
export const textOf = (c: Content['content']) =>
  typeof c === 'string' ? c : (c ?? []).map(p => p.text ?? '').join('\n')

// The one argument that identifies a tool call (the command, the file…), with worktree paths made relative.
const ARG_KEYS = ['command', 'file_path', 'pattern', 'path', 'url', 'query', 'description']

/** A tool call's name and key argument; the hub's tools show the worker they start or act on. */
export function describe({ name = '', input = {} }: Content) {
  if (!name.startsWith(MCP))
    return {
      name,
      arg: String(input[ARG_KEYS.find(k => k in input) ?? ''] ?? '').replace(
        /\/[^\s"']*\/\.machinefish\/worktrees\/[^/\s]+\//g,
        '',
      ),
    }
  const tool = name.slice(MCP.length)
  const parts =
    tool === 'start_worker'
      ? [firstLine(input.prompt), input.machine && `on ${input.machine}`]
      : tool === 'start_verifier'
        ? [input.ref ?? 'own branch', input.focus]
        : tool === 'wait'
          ? [Array.isArray(input.ids) ? input.ids.join(', ') : 'all workers']
          : [input.id, firstLine(input.prompt)]
  return { name: tool, arg: parts.filter(Boolean).join(' · ') }
}

/** What a running agent is doing now, from its latest event: the tool it runs, or thinking or writing. */
export function now(task: TaskState, all: TaskState[]) {
  const e = task.events.findLast(e => ['assistant', 'user', 'prompt', 'partial'].includes(e.type))
  if (e?.type === 'partial') return e.text ? 'writing' : 'thinking'
  const block = e?.type === 'assistant' ? contentOf(e).at(-1) : undefined
  if (block?.type === 'text') return 'writing'
  if (block?.type !== 'tool_use') return 'thinking'
  const { name, arg } = describe(block)
  if (name !== 'wait') return `${name} ${arg}`
  const ids = block.input?.ids
  const running = all.filter(t => t.parentId === task.id && t.status === 'running')
  return `waiting on ${count(Array.isArray(ids) ? ids.length : running.length, 'agent')}`
}
