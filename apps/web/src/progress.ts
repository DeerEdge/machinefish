import type { Task, TaskEvent } from '@machinefish/protocol'
import { type Content, contentOf, count, describe, firstLine, MCP, SUBAGENTS } from './activity'

/** What a run spends its time on. */
export const KINDS = {
  model: 'Thinking and writing',
  command: 'Commands',
  agents: 'Waiting on agents',
  tool: 'Other tools',
  summary: 'Summarizing the chat',
}
export type Kind = keyof typeof KINDS
/** A time it spent on one thing; the one under way has no end. */
export type Stretch = { kind: Kind; what: string; from: number; to?: number }

const WAIT = `${MCP}wait`
function toolOf({ name = '', input = {}, ...rest }: Content): { kind: Kind; what: string } {
  const call = { name, input, ...rest }
  if (name === WAIT) {
    const on = Array.isArray(input.ids) ? count(input.ids.length, 'agent') : 'its agents'
    return { kind: 'agents', what: `Waiting on ${on}` }
  }
  const { name: done, arg, doing = `${done} ${arg}` } = describe(call)
  // Claude says what a command is for.
  if (name === 'Bash') return { kind: 'command', what: firstLine(input.description ?? arg) }
  return { kind: SUBAGENTS.has(name) ? 'agents' : 'tool', what: doing[0].toUpperCase() + doing.slice(1) }
}

const timeOf = (e: TaskEvent) => e.at ?? (typeof e.timestamp === 'string' ? Date.parse(e.timestamp) : undefined)
const MODEL = { kind: 'model', what: '' } as const

/** What the run under way has done so far, in order, and how many tools it has running; `whole`: from its start, which
 * may be in events that aren't loaded. Of tools running at once, the time goes to the one that started first. */
export function progressOf(events: TaskEvent[]) {
  let list: Stretch[] = []
  let whole = false
  let summing = false
  // When the user asked, until the run that answers has begun.
  let asked: number | undefined
  const open = new Map<string, Content>()
  for (const e of events) {
    const time = timeOf(e)
    if (time === undefined || e.parent_tool_use_id || e.type === 'partial') continue
    // Never back, where what it came from tells the time differently.
    const at = Math.max(time, list.at(-1)?.from ?? 0)
    const init = e.type === 'system' && e.subtype === 'init'
    if (init || e.type === 'result') {
      list = []
      open.clear()
      summing = false
      whole = true
    }
    if (e.type === 'result') continue
    if (e.type === 'system' && e.subtype === 'status') summing = e.status === 'compacting'
    for (const c of contentOf(e)) {
      // Its plan takes no time, and Codex's comes without a result.
      if (c.type === 'tool_use' && c.id && c.name !== 'TodoWrite') open.set(c.id, c)
      if (c.type === 'tool_result' && c.tool_use_id) open.delete(c.tool_use_id)
    }
    const [first] = open.values()
    const now = first ? toolOf(first) : summing ? { kind: 'summary' as const, what: KINDS.summary } : MODEL
    const last = list.at(-1)
    if (last?.kind !== now.kind || last.what !== now.what) {
      if (last) last.to = at
      list.push({ ...now, from: (init ? asked : undefined) ?? at })
    }
    asked = e.type === 'prompt' ? at : undefined
  }
  return { list, whole, running: open.size }
}

// What it writes before a tool runs, which for a long script or file takes a while.
const DRAFTS: [RegExp, string][] = [
  [/^Bash$/, 'Writing a command'],
  [/^(Edit|Write|MultiEdit|NotebookEdit)$/, 'Writing a file'],
  [/(__start_\w+|^Agent|^Task)$/, "Writing an agent's instructions"],
]
const SAYS = new Set(['partial', 'thinking_tokens', 'assistant', 'user', 'prompt', 'init', 'status'])
/** What its model is doing, from its latest event. */
export function modelDoes(events: TaskEvent[], cli: Task['cli']) {
  const e = events.findLast(e => SAYS.has(String(e.subtype ?? e.type)) && !e.parent_tool_use_id)
  if (e?.type === 'partial' && e.text) return 'Writing a reply'
  if (e?.type === 'partial' && e.tool)
    return DRAFTS.find(([tool]) => tool.test(String(e.tool)))?.[1] ?? 'Choosing its next step'
  if (e?.subtype === 'thinking_tokens' && typeof e.estimated_tokens === 'number')
    return `Thinking, about ${e.estimated_tokens.toLocaleString()} tokens so far`
  if (e?.type === 'partial' || cli === 'codex') return 'Thinking'
  return e?.type === 'assistant' ? 'Writing' : 'Waiting for Claude to answer'
}
