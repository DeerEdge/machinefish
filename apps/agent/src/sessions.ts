import { execFile } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { open, readdir, readFile, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { type Goal, nextGoals, type TaskEvent, type TerminalSession } from '@machinefish/protocol'

// Claude Code's own records of its running sessions, subagents and background commands. They're undocumented, so
// anything unexpected is skipped. Names, descriptions, goals and statuses only, but for `follow`, whose chats show a
// session's messages to the user it is theirs.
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

const projectOf = (cwd: string) => path.join(CLAUDE, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))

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
