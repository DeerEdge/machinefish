import { execFile } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { open, readdir, readFile, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import {
  type Cli,
  type Goal,
  nextGoals,
  type PastSession,
  type TaskEvent,
  type TerminalSession,
} from '@machinefish/protocol'

// Claude Code's own records of its running sessions, subagents and background commands. They're undocumented, so
// anything unexpected is skipped. Names, descriptions, goals and statuses only, but for `follow` and an imported
// session's `pastEvents`, whose chats show a session's messages to the user it is theirs, and `pastSessions`, which
// lists past sessions by title or first prompt for that user to pick from.
const CLAUDE = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude')
const MAX_WORKERS = 12
const MAX_TEXT = 120
// How long a finished subagent or command stays listed: long enough to see it end, not to pile up.
const LINGER = 5 * 60_000

// `output`: a background command's output file.
type Worker = TerminalSession['workers'][number] & { at: number; output?: string }
const text = (value: unknown) => String(value ?? '').slice(0, MAX_TEXT)
const json = (file: string) =>
  readFile(file, 'utf8')
    .then(JSON.parse)
    .catch(() => undefined)

export const projectOf = (cwd: string) => path.join(CLAUDE, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))

async function subagents(dir: string): Promise<Worker[]> {
  const metas = (await readdir(dir).catch(() => [])).filter(n => n.endsWith('.meta.json'))
  const workers = await Promise.all(
    metas.map(async (name): Promise<Worker | undefined> => {
      const file = path.join(dir, name)
      const [meta, st] = await Promise.all([json(file), stat(file).catch(() => undefined)])
      // Claude Code marks a subagent `finished` in its meta file when it ends, so the file's time is when it ended.
      if (!meta || !st) return
      const status = meta.finished ? 'done' : 'running'
      return { id: name.slice(0, -'.meta.json'.length), description: text(meta.description), status, at: st.mtimeMs }
    }),
  )
  return workers.filter(w => w !== undefined)
}

// Background commands show up only in the session's transcript, which can run to tens of megabytes, so each is read
// once and then only from where the last read stopped.
type Transcript = {
  offset: number
  at: number
  described: Map<string, string>
  jobs: Map<string, Worker>
  goals: Goal[]
}
const transcripts = new Map<string, Transcript>()

function scan(t: Transcript, line: string, live: boolean) {
  try {
    // The Bash call says what the command is for; its result names the job; a notification, or TaskStop's result,
    // says it ended.
    if (line.includes('"run_in_background":true'))
      for (const c of JSON.parse(line).message?.content ?? [])
        if (c.type === 'tool_use' && c.input?.run_in_background) t.described.set(c.id, text(c.input.description))
    if (line.includes('"backgroundTaskId"')) {
      const { toolUseResult: r, message, timestamp } = JSON.parse(line)
      const description = t.described.get(message?.content?.[0]?.tool_use_id) || 'Background command'
      if (r?.backgroundTaskId)
        t.jobs.set(r.backgroundTaskId, {
          id: text(r.backgroundTaskId),
          description,
          status: 'running',
          job: true,
          at: Date.parse(timestamp) || 0,
          output: typeof r.backgroundOutputPath === 'string' ? r.backgroundOutputPath : undefined,
        })
    }
    if (/"(TodoWrite|TaskUpdate)"|"task":\{/.test(line)) t.goals = nextGoals(t.goals, JSON.parse(line)) ?? t.goals
  } catch {} // not the shape expected
  for (const [, notified, stopped] of line.matchAll(
    /<task-id>([\w-]+)<\/task-id>|Successfully stopped task: ([\w-]+)/g,
  )) {
    // Its first mention ended it; later ones (a resumed or compacted session quoting it) don't. Without a time, one
    // read as it's written ended now, and one from an earlier read when it started, so a restart doesn't bring back
    // every job the session ever ran.
    const job = t.jobs.get(notified ?? stopped)
    if (job?.status !== 'running') continue
    job.status = 'done'
    job.at = Date.parse(/"timestamp":"([^"]+)"/.exec(line)?.[1] ?? '') || (live ? Date.now() : job.at)
  }
}

async function read(file: string) {
  const t: Transcript = transcripts.get(file) ?? { offset: 0, at: 0, described: new Map(), jobs: new Map(), goals: [] }
  transcripts.set(file, t)
  const st = await stat(file).catch(() => undefined)
  t.at = st?.mtimeMs ?? t.at
  const size = st?.size ?? 0
  if (size <= t.offset) return t
  // A line still being written is left for the next read.
  const live = t.offset > 0
  let rest = ''
  for await (const chunk of createReadStream(file, { start: t.offset, end: size - 1, encoding: 'utf8' })) {
    const lines = (rest + chunk).split('\n')
    rest = lines.pop() ?? ''
    for (const line of lines) scan(t, line, live)
  }
  t.offset = size - Buffer.byteLength(rest)
  return t
}

/** The Claude Code sessions whose process descends from one of `shells` (terminal key → shell pid). */
export async function terminalSessions(shells: Map<string, number>): Promise<TerminalSession[]> {
  if (!shells.size) return []
  const dir = path.join(CLAUDE, 'sessions')
  const [ps, names] = await Promise.all([
    promisify(execFile)('ps', ['-axo', 'pid=,ppid=']),
    readdir(dir).catch(() => []),
  ])
  const parent = new Map(
    ps.stdout
      .trim()
      .split('\n')
      .map(l => l.trim().split(/\s+/).map(Number) as [number, number]),
  )
  const keys = new Map([...shells].map(([key, pid]) => [pid, key]))
  const sessions: TerminalSession[] = []
  const live = new Set<string>()
  for (const name of names.filter(n => /^\d+\.json$/.test(n))) {
    const s = await json(path.join(dir, name))
    // A session file can outlive its process and the pid be reused, so it must still descend from a shell.
    let key: string | undefined
    for (let pid = Number(s?.pid); pid > 1 && !key; pid = parent.get(pid) ?? 0) key = keys.get(pid)
    if (!key || typeof s.sessionId !== 'string' || typeof s.cwd !== 'string') continue
    const project = projectOf(s.cwd)
    const transcript = path.join(project, `${s.sessionId}.jsonl`)
    live.add(transcript)
    const t = await read(transcript)
    const workers = [...(await subagents(path.join(project, s.sessionId, 'subagents'))), ...t.jobs.values()]
      .filter(w => w.status === 'running' || Date.now() - w.at < LINGER)
      .sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running') || b.at - a.at)
      .slice(0, MAX_WORKERS)
      .map(({ at, output, ...w }) => w)
    sessions.push({
      key,
      cli: 'claude',
      name: text(s.name || path.basename(s.cwd)),
      status: text(s.status),
      sessionId: s.sessionId,
      cwd: s.cwd,
      at: Math.round(t.at),
      workers,
      goals: t.goals.map(g => ({ ...g, text: text(g.text) })),
    })
  }
  for (const file of transcripts.keys()) if (!live.has(file)) transcripts.delete(file)
  return sessions
}

/** The file a chat of a listed session follows: its transcript, a subagent's (`worker`), or a background command's
 * output (`job`). Only ever these, found from the session's own records. */
export function sessionFile({ sessionId, cwd }: TerminalSession, worker?: string) {
  const transcript = path.join(projectOf(cwd), `${sessionId}.jsonl`)
  if (worker === undefined) return { file: transcript }
  const output = transcripts.get(transcript)?.jobs.get(worker)?.output
  if (output) return { file: output, job: true }
  if (/^agent-\w+$/.test(worker)) return { file: path.join(projectOf(cwd), sessionId, 'subagents', `${worker}.jsonl`) }
}

// A chat opens on the transcript's last stretch, and a command's output shows as far back as this.
const TAIL = 1 << 20
const OUTPUT = 64 << 10
const FOLLOW_MS = 1000
// Claude Code's notes to itself, which it records as the user's messages.
const NOTE = /^<(task-notification|command-|local-command|system-reminder)/

/** A transcript line as the chat's event (stream-json's shape), or undefined for lines a chat doesn't show. */
function chatEvent(line: string): TaskEvent | undefined {
  try {
    const e = JSON.parse(line)
    if ((e.type !== 'user' && e.type !== 'assistant') || e.isMeta) return
    const at = Date.parse(e.timestamp) || undefined
    const content: { type: string; text?: string }[] =
      typeof e.message?.content === 'string' ? [{ type: 'text', text: e.message.content }] : (e.message?.content ?? [])
    if (e.type === 'user' && !content.some(c => c.type === 'tool_result')) {
      const text = content.flatMap(c => (c.type === 'text' ? [c.text] : [])).join('\n')
      return text && !NOTE.test(text) ? { type: 'prompt', text, uuid: e.uuid, at } : undefined
    }
    // Thinking shows nowhere in a chat, and its signatures are large.
    const shown = content.filter(c => c.type !== 'thinking' && c.type !== 'redacted_thinking')
    return shown.length ? { type: e.type, message: { content: shown }, uuid: e.uuid, at } : undefined
  } catch {} // not the shape expected
}

async function bytes(file: string, start: number, end: number) {
  const f = await open(file)
  try {
    const buf = Buffer.alloc(end - start)
    await f.read(buf, 0, buf.length, start)
    return buf
  } finally {
    await f.close()
  }
}

/** Sends a session's chat (`file` from sessionFile) as it's written, from its last stretch on; returns how to stop. */
export function follow({ file, job }: { file: string; job?: boolean }, send: (events: TaskEvent[]) => void) {
  let offset = -1
  let timer: NodeJS.Timeout | undefined
  // Not once stopped, even by a read that was under way.
  const emit = (events: TaskEvent[]) => timer && send(events)
  const read = async () => {
    const size = (await stat(file).catch(() => undefined))?.size ?? 0
    if (job && size !== offset) {
      offset = size
      const text = size ? (await bytes(file, Math.max(0, size - OUTPUT), size)).toString() : ''
      return emit([{ type: 'output', text }])
    }
    if (job || size <= offset) return
    // Whole lines only, from the first that starts after where it begins reading; one still being written waits.
    const start = offset < 0 ? Math.max(0, size - TAIL) : offset
    const buf = await bytes(file, start, size)
    const from = offset < 0 && start ? buf.indexOf(10) + 1 : 0
    const end = buf.lastIndexOf(10)
    if (end < 0) return
    offset = start + end + 1
    if (end <= from) return
    emit(
      buf
        .subarray(from, end)
        .toString()
        .split('\n')
        .map(chatEvent)
        .filter(e => e !== undefined),
    )
  }
  const poll = () =>
    read()
      .catch(() => {}) // not there yet, or gone
      .then(() => {
        if (timer) timer = setTimeout(poll, FOLLOW_MS)
      })
  timer = setTimeout(poll)
  return () => {
    clearTimeout(timer)
    timer = undefined
  }
}

/** The AskUserQuestion call a transcript waits on: the one tool call near its end without a result, so not while a
 * permission prompt for another may be showing. */
export async function pendingQuestion(file: string) {
  const { size } = await stat(file)
  type Call = { id: string; name?: string; input?: { questions?: { multiSelect?: unknown; options?: unknown }[] } }
  const calls = new Map<string, Call>()
  for (const line of (await bytes(file, Math.max(0, size - TAIL), size)).toString().split('\n'))
    try {
      for (const c of JSON.parse(line).message?.content ?? []) {
        if (c.type === 'tool_use') calls.set(c.id, c)
        if (c.type === 'tool_result') calls.delete(c.tool_use_id)
      }
    } catch {} // cut off by where the read starts, or not the shape expected
  const [call, ...more] = calls.values()
  return call?.name === 'AskUserQuestion' && !more.length && Array.isArray(call.input?.questions) ? call : undefined
}

const CODEX = process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex')
const MAX_PAST = 200
const TITLE_TAIL = 64 << 10
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** The first line of a transcript's first megabyte that `pick` makes something of, read no further than that. */
async function firstOf<T>(file: string, pick: (e: Record<string, unknown>, line: string) => T | undefined) {
  const input = createReadStream(file, { end: TAIL })
  try {
    for await (const line of createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY }))
      try {
        const found = pick(JSON.parse(line), line)
        if (found !== undefined) return found
      } catch {} // not the shape expected
  } finally {
    input.destroy()
  }
}

/** A Codex user message's text, leaving out the context Codex adds as messages of the user's (`<environment_context>`,
 * …). */
function codexPrompt(e: Record<string, unknown>) {
  const p = e.payload as { type?: string; role?: string; content?: { type: string; text?: string }[] } | undefined
  if (e.type !== 'response_item' || p?.type !== 'message' || p.role !== 'user') return
  return p.content?.find(c => c.type === 'input_text' && c.text && !c.text.startsWith('<'))?.text
}

/** What the picker shows of a transcript: its folder and first prompt from its start; a Claude session's own title
 * (one the user gave it, else its generated one) from its end, where Claude Code keeps appending it. */
async function describe(cli: Cli, file: string, at: number): Promise<PastSession | undefined> {
  if (cli === 'codex') {
    let meta: { id?: unknown; cwd?: unknown } | undefined
    const prompt = await firstOf(file, e => {
      if (e.type === 'session_meta') meta = e.payload as typeof meta
      return codexPrompt(e)
    })
    const { id, cwd } = meta ?? {}
    if (prompt && typeof id === 'string' && typeof cwd === 'string') return { cli, id, cwd, title: text(prompt), at }
    return
  }
  const first = await firstOf(file, (e, line) => {
    const event = e.type === 'user' && typeof e.cwd === 'string' && chatEvent(line)
    return event && event.type === 'prompt' ? { cwd: e.cwd as string, prompt: String(event.text) } : undefined
  })
  if (!first) return
  const { size } = await stat(file)
  const tail = (await bytes(file, Math.max(0, size - TITLE_TAIL), size)).toString().split('\n')
  const titled = (type: string) => tail.findLast(l => l.startsWith(`{"type":"${type}"`))
  const named = (line?: string) => {
    try {
      const e = JSON.parse(line ?? '')
      return e.customTitle ?? e.aiTitle
    } catch {} // none, or cut off by the tail's start
  }
  const title = named(titled('custom-title')) ?? named(titled('ai-title'))
  return { cli, id: path.basename(file, '.jsonl'), cwd: first.cwd, title: text(title || first.prompt), at }
}

// What each transcript read showed, by file and while its time is unchanged, so the picker opening again reads only
// the transcripts that changed since.
let described = new Map<string, { at: number; session?: PastSession }>()

/** The newest Claude Code and Codex sessions, from their transcripts' times and first lines only; machinefish's own
 * runs, in `worktrees`, are its chats already. */
export async function pastSessions(worktrees: string) {
  const projects = path.join(CLAUDE, 'projects')
  const rollouts = path.join(CODEX, 'sessions')
  const ours = path.basename(projectOf(worktrees))
  const claude = (
    await Promise.all(
      (
        await readdir(projects).catch(() => [])
      )
        .filter(dir => !dir.startsWith(ours))
        .map(async dir =>
          (
            await readdir(path.join(projects, dir)).catch(() => [])
          )
            .filter(n => SESSION_ID.test(n.replace(/\.jsonl$/, '')))
            .map(n => path.join(projects, dir, n)),
        ),
    )
  ).flat()
  const codex = (await readdir(rollouts, { recursive: true }).catch(() => []))
    .filter(n => /(^|\/)rollout-[^/]*\.jsonl$/.test(n))
    .map(n => path.join(rollouts, n))
  const files = await Promise.all(
    [
      ...claude.map(file => ({ cli: 'claude' as const, file })),
      ...codex.map(file => ({ cli: 'codex' as const, file })),
    ].map(async f => ({ ...f, at: (await stat(f.file).catch(() => undefined))?.mtimeMs ?? 0 })),
  )
  const found: PastSession[] = []
  const read = new Map<string, { at: number; session?: PastSession }>()
  for (const { cli, file, at } of files.sort((a, b) => b.at - a.at)) {
    if (found.length === MAX_PAST) break
    const known = described.get(file)
    const session = known?.at === at ? known.session : await describe(cli, file, Math.round(at)).catch(() => undefined)
    read.set(file, { at, session })
    if (session && !session.cwd.startsWith(worktrees + path.sep)) found.push(session)
  }
  described = read
  return found
}

/** A session's transcript, found by its id alone, which must be a session id so it can't lead anywhere else. */
export async function pastTranscript(cli: Cli, id: string, worktrees: string) {
  if (!SESSION_ID.test(id)) return
  if (cli === 'codex') {
    const rollouts = path.join(CODEX, 'sessions')
    const name = (await readdir(rollouts, { recursive: true }).catch(() => [])).find(n => n.endsWith(`-${id}.jsonl`))
    return name && path.join(rollouts, name)
  }
  const projects = path.join(CLAUDE, 'projects')
  // Not a copy machinefish made for a task's worktree, which carries on apart from the original.
  const ours = path.basename(projectOf(worktrees))
  for (const dir of (await readdir(projects).catch(() => [])).filter(d => !d.startsWith(ours))) {
    const file = path.join(projects, dir, `${id}.jsonl`)
    if (await stat(file).catch(() => undefined)) return file
  }
}

/** A Codex transcript line as the chat's event: what the user and Codex said, without its tool calls. */
function codexEvent(line: string): TaskEvent | undefined {
  try {
    const e = JSON.parse(line)
    const at = Date.parse(e.timestamp) || undefined
    const prompt = codexPrompt(e)
    if (prompt) return { type: 'prompt', text: prompt, at }
    const p = e.payload
    if (e.type !== 'response_item' || p?.type !== 'message' || p.role !== 'assistant') return
    const said = (p.content as { type: string; text?: string }[]).filter(c => c.type === 'output_text' && c.text)
    if (said.length)
      return { type: 'assistant', message: { content: said.map(c => ({ type: 'text', text: c.text })) }, at }
  } catch {} // not the shape expected
}

/** A transcript's last stretch as chat events, as a chat following it would open on. */
export async function pastEvents(cli: Cli, file: string) {
  const { size } = await stat(file)
  const start = Math.max(0, size - TAIL)
  const lines = (await bytes(file, start, size)).toString().split('\n')
  // A line cut off by where reading starts, or one still being written, would only fail to parse.
  return lines
    .slice(start ? 1 : 0)
    .map(cli === 'codex' ? codexEvent : chatEvent)
    .filter(e => e !== undefined)
}
