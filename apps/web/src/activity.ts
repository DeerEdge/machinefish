import type { Loop, Task, TaskEvent, TaskState } from '@machinefish/protocol'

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
/** Claude Code's computer use: the user's own screen, mouse and keyboard. */
export const COMPUTER = /^mcp__computer-use__/
export const SUBAGENTS = new Set(['Task', 'Agent'])

export const contentOf = (e: TaskEvent) =>
  ((e.message as { content?: Content[] } | undefined)?.content ?? []) as Content[]
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
/** The agents it started, and theirs: `id` is a task's, or a terminal session's key. */
export const descendants = (id: string, all: TaskState[]): TaskState[] =>
  all.filter(c => c.parentId === id).flatMap(c => [c, ...descendants(c.id, all)])
/** For one with agents under it: how many of them run ("3 running", '' for none), and what they and it cost at API
 * prices ("$1.24"). */
export function rollup(id: string, all: TaskState[]) {
  const tree = descendants(id, all)
  if (!tree.length) return
  const running = tree.filter(c => c.status === 'running').length
  const cost = [...tree, ...all.filter(t => t.id === id)].reduce((sum, t) => sum + (t.spend?.cost ?? 0), 0)
  return { running: running ? `${running} running` : '', cost: `$${cost.toFixed(2)}` }
}
export const firstLine = (v: unknown) => String(v ?? '').split('\n')[0]
/** A chat's prompt, after its title (the model, for a chat comparing models) if it has one. */
export const titleOf = (t: Task) => t.name || (t.title ? `${t.title} · ${t.prompt}` : t.prompt)
/** The model its last run used, as the run's init event names it (an alias or the default leaves it unsaid), else the
 * one picked for it. */
export const modelOf = (task: TaskState) => task.ran ?? task.model
export const textOf = (c: Content['content']) =>
  typeof c === 'string' ? c : (c ?? []).map(p => p.text ?? '').join('\n')

// The one argument that identifies a tool call (the command, the file, the page…), with worktree paths made relative.
const ARG_KEYS = ['command', 'file_path', 'pattern', 'path', 'url', 'query', 'element', 'text', 'key', 'description']

// Web, browser and computer tools read as what they did, and in the sidebar as what they're doing. An MCP tool goes by
// its name, less any browser_, app_ or take_ prefix so every browser's and computer's server reads alike, and one it
// has no words for by its name in words.
const ACTIONS: [RegExp, done: string, doing: string][] = [
  [/^WebSearch$/, 'Searched the web', 'searching the web for'],
  [/^WebFetch$/, 'Fetched', 'reading'],
  [/^(navigate|new)(_page)?$/, 'Opened', 'opening'],
  [/^(left_|right_|middle_|double_|triple_)?click$/, 'Clicked', 'clicking'],
  [/^type$/, 'Typed', 'typing'],
  [/^(fill|fill_form|form_input)$/, 'Filled in', 'filling in'],
  [/^(press_)?key$/, 'Pressed', 'pressing'],
  [/^screenshot$/, 'Took a screenshot', 'taking a screenshot'],
  [/^(snapshot|read_page|get_page_text)$/, 'Read the page', 'reading the page'],
  [/^scroll$/, 'Scrolled', 'scrolling'],
  [/^hover$/, 'Hovered over', 'hovering over'],
  [/^(evaluate|evaluate_script|javascript_tool)$/, 'Ran a script', 'running a script'],
  [/^request_access$/, 'Asked to use the computer', 'asking to use the computer'],
]
const hostOf = (url: string) => URL.parse(url)?.host || url
// The words searched for, and what a browser or computer clicked or typed.
const QUOTED = new Set(['query', 'element', 'text'])

/** A tool call's name and key argument, and for a web, browser or computer tool what it's `doing` while it runs; the
 * hub's tools show the worker they start or act on. */
export function describe({ name = '', input = {} }: Content): { name: string; arg: string; doing?: string } {
  // Claude reads a web page through its web-fetch agent, asked in words that name the page.
  if (SUBAGENTS.has(name) && input.subagent_type === 'web-fetch') {
    const url = /https?:\/\/[^\s"'`<>)]+/.exec(String(input.prompt))?.[0] ?? String(input.description ?? '')
    return { name: 'Fetched', arg: url, doing: `reading ${hostOf(url)}` }
  }
  if (!name.startsWith(MCP)) {
    const key = ARG_KEYS.find(k => k in input) ?? ''
    const arg = String(input[key] ?? '').replace(/\/[^\s"']*\/\.machinefish\/worktrees\/[^/\s]+\//g, '')
    // An MCP tool by its own name, or a browser's `computer` tool by the action it takes.
    const tool = name.startsWith('mcp__')
      ? String((name.endsWith('__computer') ? input.action : name.split('__')[2]) || name)
      : name
    const short = tool.replace(/^(browser_|app_)?(take_)?/, '')
    const action = ACTIONS.find(([verb]) => verb.test(short))
    if (!action && tool === name) return { name, arg } // Claude's own tools go by their names
    const words = short.replaceAll('_', ' ')
    let [done, doing] = action ? [action[1], action[2]] : [words, words]
    if (key === 'element' && done === 'Typed') [done, doing] = ['Typed into', 'typing into']
    const at = input.coordinate
    const shown = Array.isArray(at) ? `at (${at.join(', ')})` : QUOTED.has(key) ? `'${firstLine(arg)}'` : arg
    return {
      name: done[0].toUpperCase() + done.slice(1),
      arg: shown,
      doing: `${doing} ${key === 'url' ? hostOf(arg) : shown}`.trim(),
    }
  }
  const tool = name.slice(MCP.length)
  const parts =
    tool === 'start_worker'
      ? [firstLine(input.prompt), input.machine && `on ${input.machine}`]
      : tool === 'start_verifier'
        ? [input.ref ?? 'own branch', input.focus]
        : tool === 'wait'
          ? [Array.isArray(input.ids) ? input.ids.join(', ') : 'all workers']
          : tool === 'move_to_repo'
            ? [input.repo]
            : [input.id, firstLine(input.prompt ?? input.text)]
  return { name: tool, arg: parts.filter(Boolean).join(' · ') }
}

const UNITS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }
/** How long `10m` is, in ms (units s, m, h, d); undefined for anything else. */
export const spanOf = (typed: string) => {
  const [, n, unit] = /^(\d+)([smhd])$/.exec(typed) ?? []
  return n ? Number(n) * UNITS[unit as keyof typeof UNITS] : undefined
}
const span = (ms: number) => {
  const [unit, size] = Object.entries(UNITS).findLast(([, size]) => ms >= size) ?? ['s', 1000]
  return `${Math.round((ms / size) * 10) / 10}${unit}`
}
/** When a loop next runs, as a time of day or (`soon`) how long until then, or that it's running, due or paused. */
export function loopNext(l: Loop, running: boolean, now: number, soon?: boolean) {
  if (l.paused) return soon ? 'paused' : l.paused
  if (running || !l.next) return running ? 'running' : ''
  const wait = l.next - now
  if (l.goals && !l.failed && !l.held) return 'up next'
  if (wait <= 0) return 'due'
  if (soon) return `next in ${wait < UNITS.h ? `${Math.ceil(wait / UNITS.m)}m` : span(wait)}`
  return `next ${new Date(l.next).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
}
/** A loop in a line: how often it runs (a backlog, how many goals wait), how far along it is, and when it next runs or why it doesn't. */
export const loopLine = (l: Loop, running: boolean, now: number) =>
  (l.goals
    ? ['Backlog', `${l.goals.length} to go`, loopNext(l, running, now)]
    : [l.every ? `Every ${span(l.every)}` : 'Self-paced', `run ${l.runs}/${l.max}`, loopNext(l, running, now)]
  )
    .filter(Boolean)
    .join(' · ')

/** What a running agent is doing now, from its latest step: the tool it runs, or thinking or writing. */
export function now(task: TaskState, all: TaskState[]) {
  const e = task.step
  if (e?.type === 'partial') return e.text ? 'writing' : 'thinking'
  const block = e?.type === 'assistant' ? contentOf(e).at(-1) : undefined
  if (block?.type === 'text') return 'writing'
  if (block?.type !== 'tool_use') return 'thinking'
  const { name, arg, doing } = describe(block)
  if (name !== 'wait') return doing ?? `${name} ${arg}`
  const ids = block.input?.ids
  const running = all.filter(t => t.parentId === task.id && t.status === 'running')
  return `waiting on ${count(Array.isArray(ids) ? ids.length : running.length, 'agent')}`
}
