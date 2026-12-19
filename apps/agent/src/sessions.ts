import { execFile } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { type Goal, nextGoals, type TerminalSession } from '@machinefish/protocol'

// Claude Code's own records of its running sessions, subagents and background commands. They're undocumented, so
// anything unexpected is skipped. Names, descriptions, goals and statuses only: other transcript content never leaves
// this file.
const CLAUDE = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude')
const MAX_WORKERS = 12
const MAX_TEXT = 120
// How long a finished subagent or command stays listed: long enough to see it end, not to pile up.
const LINGER = 5 * 60_000

type Worker = TerminalSession['workers'][number] & { at: number }
const text = (value: unknown) => String(value ?? '').slice(0, MAX_TEXT)
const json = (file: string) =>
  readFile(file, 'utf8')
    .then(JSON.parse)
    .catch(() => undefined)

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
type Transcript = { offset: number; described: Map<string, string>; jobs: Map<string, Worker>; goals: Goal[] }
const transcripts = new Map<string, Transcript>()

function scan(t: Transcript, line: string) {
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
        })
    }
    if (/"(TodoWrite|TaskUpdate)"|"task":\{/.test(line)) t.goals = nextGoals(t.goals, JSON.parse(line)) ?? t.goals
  } catch {} // not the shape expected
  for (const [, notified, stopped] of line.matchAll(
    /<task-id>([\w-]+)<\/task-id>|Successfully stopped task: ([\w-]+)/g,
  )) {
    const job = t.jobs.get(notified ?? stopped)
    if (!job) continue
    job.status = 'done'
    job.at = Date.parse(/"timestamp":"([^"]+)"/.exec(line)?.[1] ?? '') || Date.now()
  }
}

async function read(file: string) {
  const t: Transcript = transcripts.get(file) ?? { offset: 0, described: new Map(), jobs: new Map(), goals: [] }
  transcripts.set(file, t)
  const size = (await stat(file).catch(() => undefined))?.size ?? 0
  if (size <= t.offset) return t
  // A line still being written is left for the next read.
  let rest = ''
  for await (const chunk of createReadStream(file, { start: t.offset, end: size - 1, encoding: 'utf8' })) {
    const lines = (rest + chunk).split('\n')
    rest = lines.pop() ?? ''
    for (const line of lines) scan(t, line)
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
    const project = path.join(CLAUDE, 'projects', s.cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    const transcript = path.join(project, `${s.sessionId}.jsonl`)
    live.add(transcript)
    const t = await read(transcript)
    const workers = [...(await subagents(path.join(project, s.sessionId, 'subagents'))), ...t.jobs.values()]
      .filter(w => w.status === 'running' || Date.now() - w.at < LINGER)
      .sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running') || b.at - a.at)
      .slice(0, MAX_WORKERS)
      .map(({ at, ...w }) => w)
    sessions.push({
      key,
      cli: 'claude',
      name: text(s.name || path.basename(s.cwd)),
      status: text(s.status),
      sessionId: s.sessionId,
      cwd: s.cwd,
      workers,
      goals: t.goals.map(g => ({ ...g, text: text(g.text) })),
    })
  }
  for (const file of transcripts.keys()) if (!live.has(file)) transcripts.delete(file)
  return sessions
}
