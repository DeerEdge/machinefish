import type { TaskEvent } from '@machinefish/protocol'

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
const firstLine = (v: unknown) => String(v ?? '').split('\n')[0]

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
      : tool === 'wait'
        ? [Array.isArray(input.ids) ? input.ids.join(', ') : 'all workers']
        : [input.id, firstLine(input.prompt)]
  return { name: tool, arg: parts.filter(Boolean).join(' · ') }
}
