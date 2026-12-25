import type { TaskEvent, TaskState } from '@machinefish/protocol'
import {
  CircleCheck,
  CircleX,
  ExternalLink,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  MessageSquare,
  Monitor,
  MonitorX,
  Play,
  ShieldCheck,
  ShieldX,
  X,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { COMPUTER, type Content, contentOf, describe, firstLine, textOf } from './activity'
import { hub } from './hub'
import s from './Timeline.module.css'

const KINDS = {
  started: [Play, 'Started'],
  followUp: [MessageSquare, 'Follow-up'],
  done: [CircleCheck, 'Finished'],
  failed: [CircleX, 'Failed'],
  commit: [GitCommitHorizontal, 'Committed'],
  merge: [GitMerge, 'Merged'],
  pr: [GitPullRequest, 'Opened'],
  pass: [ShieldCheck, 'Verifier passed'],
  fail: [ShieldX, 'Verifier failed'],
  computer: [Monitor, 'Used the computer'],
  denied: [MonitorX, 'Computer use not allowed'],
} as const
type Item = { key: string; kind: keyof typeof KINDS; detail: string; at: number; task: TaskState; url?: string }

const MAX_ITEMS = 200
// The tasks whose latest events it loads: each is up to a page of them, megabytes with screenshots.
const RECENT = 10
// git commit prints `[branch sha] subject` for each commit it makes; with -q, nothing, so `-m`'s first line stands in.
const COMMITTED = /^\[\S+(?: \(root-commit\))? ([0-9a-f]{7,})\] (.*)$/gm
const MESSAGE = /-m\s+(["'])([^$].*?)\1/
const MERGE = /\bgit\s+merge(?![-\w])/
const VERDICT = /VERDICT: (PASS|FAIL)/

// Events from before hubs stamped them still carry Claude's own time; the rest are left out.
const timeOf = (e: TaskEvent) => e.at ?? Date.parse(String(e.timestamp ?? e.written_at))
// What `git merge` merged: its first argument that isn't a flag or a quoted message.
const mergedRef = (command: string) =>
  command
    .split(MERGE)[1]
    ?.split(/[;&|]/)[0]
    .trim()
    .split(/\s+/)
    .find(arg => /^[\w./-]+$/.test(arg) && !arg.startsWith('-'))

/** The milestones in one task's events: runs starting and ending, commits, merges, pull requests, verdicts, and each
 * run's first use of the user's screen (or attempt at it). */
function milestones(task: TaskState) {
  const items: Item[] = []
  const calls = new Map<string, Content>()
  // A page that doesn't start at its first event doesn't start with its first prompt.
  let prompts = task.from ? 1 : 0
  let screen = false
  for (const e of task.events) {
    const add = (kind: Item['kind'], detail: string, key = '', url?: string) =>
      items.push({ key: `${task.id}${e.uuid}${key}`, kind, detail, at: timeOf(e), task, url })
    if (e.type === 'prompt') {
      add(prompts++ ? 'followUp' : 'started', firstLine(e.text))
      screen = false
    } else if (e.type === 'error') add('failed', firstLine(e.message))
    else if (e.type === 'pr') add('pr', String(e.url).replace(/^.*\/pull\//, 'PR #'), '', String(e.url))
    else if (e.type === 'result') {
      const verdict = task.role === 'verifier' ? VERDICT.exec(String(e.result))?.[1] : undefined
      if (verdict) add(verdict === 'PASS' ? 'pass' : 'fail', task.ref ?? '')
      else add(e.is_error ? 'failed' : 'done', firstLine(task.prompt))
    }
    for (const c of contentOf(e)) {
      if (c.type === 'tool_use' && c.id) calls.set(c.id, c)
      const used = c.type === 'tool_result' ? calls.get(c.tool_use_id ?? '') : undefined
      if (used && COMPUTER.test(used.name ?? '') && !screen) {
        screen = true
        const { name, arg } = describe(used)
        add(c.is_error ? 'denied' : 'computer', `${name} ${arg}`.trim(), `${c.tool_use_id}c`)
      }
      const command = used?.name === 'Bash' && !c.is_error ? String(used.input?.command ?? '') : ''
      if (/\bgit\s+commit\b/.test(command)) {
        const commits = [...textOf(c.content).matchAll(COMMITTED)].map(([, sha, subject]) => `${sha} ${subject}`)
        if (!commits.length) commits.push(MESSAGE.exec(command)?.[2] ?? '')
        for (const [i, commit] of commits.entries()) add('commit', commit, `${c.tool_use_id}${i}`)
      }
      const ref = mergedRef(command)
      if (ref) add('merge', ref, `${c.tool_use_id}m`)
    }
  }
  return items
}

// A task's object changes with each event, so unchanged tasks keep their milestones.
const cache = new WeakMap<TaskState, Item[]>()
function milestonesOf(task: TaskState) {
  const items = cache.get(task) ?? milestones(task)
  cache.set(task, items)
  return items
}

export function ago(at: number) {
  const min = Math.floor((Date.now() - at) / 60_000)
  if (min < 1) return 'now'
  return min < 60 ? `${min}m` : min < 1440 ? `${Math.floor(min / 60)}h` : `${Math.floor(min / 1440)}d`
}

type Props = { tasks: TaskState[]; onOpen: (taskId: string) => void; onClose: () => void }

/** Recent activity across every task, newest first; a row opens its task. */
export function Timeline({ tasks, onOpen, onClose }: Props) {
  // Tick so relative times move while nothing happens.
  const [, setTick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setTick(n => n + 1), 30_000)
    return () => clearInterval(timer)
  }, [])
  // Milestones are in tasks' events, which load as their chats show: here the latest page of the most recently active
  // tasks, one at a time, asked again after a reconnect.
  const unloaded = tasks
    .toSorted((a, b) => (b.last ?? 0) - (a.last ?? 0))
    .slice(0, RECENT)
    .find(t => t.from === undefined)?.id
  useEffect(() => {
    if (!unloaded) return
    const ask = () => hub.send({ t: 'task.events', id: unloaded })
    ask()
    return hub.on(msg => msg.t === 'snapshot' && ask())
  }, [unloaded])
  const items = tasks
    .flatMap(milestonesOf)
    .filter(i => !Number.isNaN(i.at))
    .sort((a, b) => b.at - a.at)
    .slice(0, MAX_ITEMS)

  return (
    <aside className={s.timeline} aria-label="Timeline">
      <header className={s.head}>
        Timeline
        <button type="button" aria-label="Close timeline" onClick={onClose}>
          <X />
        </button>
      </header>
      {items.length ? (
        <ol className={s.list}>
          {items.map(i => {
            const [Icon, verb] = KINDS[i.kind]
            return (
              <li key={i.key} className={s.item}>
                <button type="button" className={s.row} title={`${verb} ${i.detail}`} onClick={() => onOpen(i.task.id)}>
                  <Icon className={s[i.kind]} />
                  <span className={s.text}>
                    <b>{verb}</b> {i.detail}
                  </span>
                  <span className={s.where}>
                    {i.task.machineId} · {i.task.repo.split('/').pop()}
                  </span>
                  <time dateTime={new Date(i.at).toISOString()}>{ago(i.at)}</time>
                </button>
                {i.url && (
                  <a className={s.link} href={i.url} target="_blank" rel="noreferrer" aria-label="Open pull request">
                    <ExternalLink />
                  </a>
                )}
              </li>
            )
          })}
        </ol>
      ) : (
        <p className={s.empty}>No activity yet.</p>
      )}
    </aside>
  )
}
