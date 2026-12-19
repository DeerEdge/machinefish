import type { Task, TaskEvent, TaskState } from '@machinefish/protocol'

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
export const firstLine = (v: unknown) => String(v ?? '').split('\n')[0]
/** A chat's prompt, after its title (the model, for a chat comparing models) if it has one. */
export const titleOf = (t: Task) => (t.title ? `${t.title} · ${t.prompt}` : t.prompt)
/** The model its last run used, as the run's init event names it (an alias or the default leaves it unsaid), else the
 * one picked for it. */
export function modelOf(task: TaskState) {
  const used = task.events.findLast(e => e.type === 'system' && e.subtype === 'init')?.model
  return typeof used === 'string' ? used : task.model
}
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
  const { name, arg, doing } = describe(block)
  if (name !== 'wait') return doing ?? `${name} ${arg}`
  const ids = block.input?.ids
  const running = all.filter(t => t.parentId === task.id && t.status === 'running')
  return `waiting on ${count(Array.isArray(ids) ? ids.length : running.length, 'agent')}`
}
