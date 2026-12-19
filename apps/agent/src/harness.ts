// What each agent CLI is told and allowed for its role, and how its output reads as Claude's stream-json.
import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { EFFORTS, MODELS, type Task, type TaskEvent } from '@machinefish/protocol'

// Permission rules match a command's start, so chained, piped or flagged forms of an allowed command fall through to
// an approval that a headless run can't give: seen when agents tried `pnpm -s typecheck && pnpm -s lint | tail`.
const ONE_COMMAND = `Run each shell command on its own, written plainly (for example \`pnpm typecheck\`, then \
\`pnpm lint\`): chaining with && or ;, pipes, redirects or extra flags make it need an approval you cannot get.`
const ORCHESTRATOR = `You are a machinefish orchestrator. Plan the work, then delegate independent parts to worker \
agents with the machinefish tools: start_worker runs each in parallel in its own git worktree and branch, on this \
machine or another one; use wait, read and send to follow up. Workers commit to their branches, so you can merge \
them (git merge machinefish/<id>) into yours. Do small things yourself and review what workers return. Before \
you finish, commit and run start_verifier on your branch; fix or delegate what it finds until it passes. End \
with a summary. ${ONE_COMMAND}`
const WORKER = (commit: string) => `You are a machinefish worker: an orchestrator gave you this task and sees only \
your final message. Work in your worktree, ${commit}, and end with a short summary of what you did and anything \
left undone.`
const VERIFIER = `You are a machinefish verifier. Strictly check, and never change, the code in your worktree: the \
branch under review. Run its type checks, linters and tests (install dependencies first if needed), check it \
against the repository's rules (CLAUDE.md, contributing docs, conventions), and review it for security problems \
(injection, secrets, unsafe input handling, missing auth). End with one line, exactly "VERDICT: PASS" or \
"VERDICT: FAIL", then the findings (file:line, problem, fix), most severe first. ${ONE_COMMAND}`
// Commands a verifier may run. Default mode refuses everything else, writes included, since headless runs can't ask.
const CHECKS = [
  ...['install', 'typecheck', 'lint', 'test', 'build', 'run'].flatMap(c => [`Bash(pnpm ${c}:*)`, `Bash(npm ${c}:*)`]),
  'Bash(npm ci:*)',
  'Bash(npx tsc:*)',
  'Bash(cargo check:*)',
  'Bash(cargo clippy:*)',
  'Bash(cargo test:*)',
  'Bash(go vet:*)',
  'Bash(go test:*)',
  'Bash(git diff:*)',
  'Bash(git log:*)',
  'Bash(git show:*)',
]

// Headless runs can't approve tools, so orchestrators and workers may use the MCP servers of installed plugins:
// the user installed them for agents to use. Verifiers keep to their checks.
async function pluginTools() {
  const file = path.join(os.homedir(), '.claude', 'plugins', 'installed_plugins.json')
  const json = (f: string) =>
    readFile(f, 'utf8')
      .then(JSON.parse)
      .catch(() => ({}))
  const servers = (v: unknown) => (v && typeof v === 'object' ? Object.keys(v) : []) // plugin.json may give a path
  const rules = new Set<string>()
  for (const [id, installs] of Object.entries<{ installPath: string }[]>((await json(file)).plugins ?? {}))
    for (const { installPath } of installs) {
      const mcp = await json(path.join(installPath, '.mcp.json'))
      const manifest = await json(path.join(installPath, '.claude-plugin', 'plugin.json'))
      for (const server of [...servers(mcp.mcpServers ?? mcp), ...servers(manifest.mcpServers)])
        rules.add(`mcp__plugin_${id.split('@')[0]}_${server}`)
    }
  return [...rules]
}

/** Tells a run its role and what it may do; orchestrators also get the hub's tools, under their own token. */
export async function roleArgs(task: Task, mcpUrl: string, token?: string) {
  if (task.role === 'verifier')
    return ['--permission-mode', 'default', '--append-system-prompt', VERIFIER, '--allowedTools', ...CHECKS]
  // acceptEdits: file edits (and filesystem-only shell commands) in the worktree run unprompted; anything else
  // needs a permission rule, since headless runs cannot ask.
  const commits = ['--permission-mode', 'acceptEdits', '--allowedTools', 'Bash(git add:*)', 'Bash(git commit:*)']
  // Workers also run the project's checks, so they can test what they wrote.
  const plugins = await pluginTools()
  if (task.role === 'worker' || !token)
    return [
      ...commits,
      ...CHECKS,
      ...plugins,
      '--append-system-prompt',
      `${WORKER('commit your changes to your branch with a clear message')} ${ONE_COMMAND}`,
    ]
  const servers = { machinefish: { type: 'http', url: mcpUrl, headers: { Authorization: `Bearer ${token}` } } }
  return [
    ...commits,
    '--append-system-prompt',
    ORCHESTRATOR,
    '--mcp-config',
    JSON.stringify({ mcpServers: servers }),
    '--allowedTools',
    'mcp__machinefish',
    'Bash(git merge:*)',
    ...plugins,
  ]
}

// The hub checks these too, but this is where they reach a command line. Codex has no effort flag, only its config key.
export const modelArgs = ({ model, effort, cli = 'claude' }: Task) => [
  ...(model && MODELS[cli].includes(model) ? ['--model', model] : []),
  ...(!effort || !EFFORTS.includes(effort)
    ? []
    : cli === 'codex'
      ? ['-c', `model_reasoning_effort="${effort}"`]
      : ['--effort', effort]),
]

/** `codex exec` for a Codex worker, new or resumed. Its sandbox may write only the worktree, which leaves out the
 * repository's .git, so it can't commit; its changes are committed for it when it finishes. It never asks for
 * approval: nobody could answer. `-c`, since `exec resume` has no sandbox flag. */
export function codexArgs(task: Task, prompt: string, session?: string) {
  const args = [
    '--json',
    ...modelArgs(task),
    '-c',
    'sandbox_mode="workspace-write"',
    '-c',
    'approval_policy="never"',
    '--',
  ]
  const role = WORKER('leave your changes uncommitted (machinefish commits them to your branch when you finish)')
  return ['exec', ...(session ? ['resume', ...args, session, prompt] : [...args, `${role}\n\n${prompt}`])]
}

type CodexItem = {
  id: string
  type: string
  text?: string
  command?: string
  aggregated_output?: string
  status?: string
  changes?: { path: string; kind: string }[]
}

/** Translates one Codex run's events into Claude's stream-json shape, which the chat and the hub's tools read;
 * `onThread` gets the thread id to resume later. */
export function codexEvents(onThread: (id: unknown) => void) {
  const runId = crypto.randomUUID() // item ids restart with each run, but the chat matches results to calls by id
  let answer = ''
  const tool = (content: Record<string, unknown>) => ({
    type: content.type === 'tool_use' ? 'assistant' : 'user',
    message: { content: [content] },
  })
  return (e: TaskEvent): TaskEvent | undefined => {
    const item = e.item as CodexItem | undefined
    if (e.type === 'thread.started') onThread(e.thread_id)
    else if (e.type === 'turn.completed')
      return { type: 'result', subtype: 'success', is_error: false, result: answer, usage: e.usage }
    else if (e.type === 'turn.failed') return { type: 'error', message: (e.error as { message?: string })?.message }
    else if (e.type === 'error') return e
    else if (item?.type === 'agent_message' && e.type === 'item.completed') {
      answer = item.text ?? ''
      return { type: 'assistant', message: { content: [{ type: 'text', text: answer }] } }
    } else if (item?.type === 'command_execution' || item?.type === 'file_change') {
      const id = `${runId}-${item.id}`
      if (e.type === 'item.started') {
        const call = item.command
          ? { name: 'Bash', input: { command: item.command } }
          : { name: 'apply_patch', input: { path: item.changes?.map(c => c.path).join(' ') } }
        return tool({ type: 'tool_use', id, ...call })
      }
      if (e.type !== 'item.completed') return
      const content = item.aggregated_output ?? item.changes?.map(c => `${c.kind} ${c.path}`).join('\n')
      return tool({ type: 'tool_result', tool_use_id: id, is_error: item.status !== 'completed', content })
    }
  }
}
