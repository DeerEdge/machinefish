// mf: machinefish's tools in its terminals, a thin client of the hub's MCP endpoint under the terminal's own token.
import { request } from 'node:http'

const HELP = `mf: machinefish's agents from this terminal

  mf machines                         machines on the hub, with their load
  mf models                           the models each machine can run
  mf start "prompt" [options]         start a worker in its own worktree and branch; prints its id
  mf verify [ref] [--focus text]      start a read-only verifier on a branch
  mf orchestrate "prompt" --machine m start an orchestrator on another machine
  mf agents                           the agents this terminal started
  mf wait [id…] [--timeout seconds]   wait for them to finish; prints their answers, then closes them
                                      (--any: until one finishes)
  mf read id                          an agent's answer, or what it last said
  mf send id "message"                send a finished agent a follow-up
  mf stop id                          stop a running agent

Options: --model id, --effort level, --machine id, --repo path (default: this folder). --json prints JSON.
Starting on a paired computer without Full trust asks you in machinefish first.`

// Each command's tool and positional arguments; `ids` takes the rest.
const COMMANDS: Record<string, [string, ...string[]]> = {
  machines: ['machines'],
  models: ['models'],
  agents: ['agents'],
  start: ['start_worker', 'prompt'],
  verify: ['start_verifier', 'ref'],
  orchestrate: ['start_orchestrator', 'prompt'],
  wait: ['wait', 'ids'],
  read: ['read', 'id'],
  send: ['send', 'id', 'prompt'],
  stop: ['stop', 'id'],
}

function fail(text: string): never {
  console.error(`mf: ${text}`)
  process.exit(1)
}

const [name = 'help', ...rest] = process.argv.slice(2)
if (!COMMANDS[name]) {
  if (!['help', '-h', '--help'].includes(name)) fail(`no command ${name}; see mf help`)
  console.log(HELP)
  process.exit()
}
const [tool, ...positional] = COMMANDS[name]
const args: Record<string, unknown> = {}
let json = false
for (let i = 0; i < rest.length; i++) {
  const flag = /^--(\w+)$/.exec(rest[i])?.[1]
  if (flag === 'json') json = true
  else if (flag === 'any') args.any = true
  else if (flag) {
    if (i + 1 >= rest.length) fail(`--${flag} needs a value`)
    args[flag === 'timeout' ? 'timeout_seconds' : flag] = flag === 'timeout' ? Number(rest[++i]) : rest[++i]
  } else if (positional[0] === 'ids') args.ids = [...((args.ids as string[]) ?? []), rest[i]]
  else if (positional.length) args[positional.shift() as string] = rest[i]
  else fail(`unexpected ${rest[i]}; see mf help`)
}
if (positional[0] && !['ids', 'ref'].includes(positional[0]) && !(positional[0] in args))
  fail(`mf ${name} needs ${positional.join(' and ')}; see mf help`)
// Agents start in this folder, as they would in an orchestrator's.
if (tool.startsWith('start_')) args.repo ??= process.cwd()

const { MACHINEFISH_MCP_URL: url, MACHINEFISH_MCP_TOKEN: token } = process.env
if (!url || !token) fail('run me in a machinefish terminal')
const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } })
// node:http rather than fetch, whose 300 s header timeout a long wait would hit.
const reply = await new Promise<string>((resolve, reject) =>
  request(
    url,
    { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } },
    res => {
      if (res.statusCode !== 200)
        reject(new Error(`the hub didn't accept this terminal (HTTP ${res.statusCode}): only its own computer's can`))
      let text = ''
      res.on('data', chunk => (text += chunk)).on('end', () => resolve(text))
    },
  )
    .on('error', reject)
    .end(body),
).catch(e => fail((e as Error).message))
const { result } = JSON.parse(reply) as { result: { content: { text: string }[]; isError?: boolean } }
const text = result.content[0].text
if (result.isError) fail(text)
if (json) {
  console.log(text)
  process.exit()
}

/** Readable output: one line per scalar, nested values indented under their key, long answers last. */
function show(value: unknown, indent = ''): string {
  if (Array.isArray(value))
    return value.every(v => typeof v !== 'object')
      ? `${indent}${value.join(', ')}`
      : value.map(v => show(v, indent)).join('\n\n')
  if (!value || typeof value !== 'object') return `${indent}${value ?? ''}`
  const entries = Object.entries(value).filter(([, v]) => v !== undefined && v !== null)
  const scalars = entries.filter(([k, v]) => typeof v !== 'object' && k !== 'output')
  const nested = entries.filter(([k, v]) => typeof v === 'object' || k === 'output')
  return [
    ...scalars.map(([k, v]) => `${indent}${k}: ${v}`),
    ...nested.map(([k, v]) => `${indent}${k}:\n${show(v, `${indent}  `)}`),
  ].join('\n')
}
const parsed: unknown = /^[[{]/.test(text) ? JSON.parse(text) : text
type Row = Record<string, unknown>
// One machine or model per line: there are many, and their fields line up.
if (name === 'machines') {
  const { machines, recommended } = parsed as { machines: (Row & { agents: Row[] })[]; recommended: Row[] }
  for (const m of machines) {
    console.log(
      `${String(m.id).padEnd(20)} ${m.online ? 'online ' : 'offline'} ${m.os}  cpu ${m.cpuPercent ?? '-'}%  mem ${m.memUsedPercent}%  agents ${m.agents.length}  free ${m.freeSlots}/${m.slots}`,
    )
    for (const a of m.agents)
      console.log(`  ${a.id}  ${String(a.role).padEnd(12)} ${String(a.model).padEnd(24)} ${a.task}`)
  }
  for (const r of recommended) console.log(`recommended: ${r.machine}  ${r.reason}`)
} else if (name === 'models')
  for (const { machine, models } of parsed as { machine: string; models: Row[] }[]) {
    console.log(`${machine}:`)
    for (const m of models) console.log(`  ${String(m.id).padEnd(28)} ${String(m.costBasis).padEnd(12)} ${m.label}`)
  }
else if (text !== '[]') console.log(show(parsed))
