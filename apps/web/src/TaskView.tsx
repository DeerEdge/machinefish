import type { TaskEvent, TaskState } from '@fleet/protocol'
import { GitBranch } from 'lucide-react'
import s from './TaskView.module.css'

type Line = { kind: 'text' | 'tool' | 'note' | 'error'; text: string }
type Block = { type: string; text?: string; name?: string; input?: Record<string, unknown> }

// Show the one argument that identifies a tool call (the command, the file…), not the whole input.
const summarize = (input: Record<string, unknown> = {}) =>
  String(input.command ?? input.file_path ?? input.pattern ?? input.url ?? JSON.stringify(input)).slice(0, 200)

/** Turns Claude Code stream-json events into readable lines; tool results and bookkeeping are skipped. */
function lines(e: TaskEvent): Line[] {
  if (e.type === 'assistant') {
    const content = (e.message as { content: Block[] }).content
    return content.flatMap((b): Line[] =>
      b.type === 'text' && b.text
        ? [{ kind: 'text', text: b.text }]
        : b.type === 'tool_use'
          ? [{ kind: 'tool', text: `${b.name} ${summarize(b.input)}` }]
          : [],
    )
  }
  if (e.type === 'system' && e.subtype === 'init') return [{ kind: 'note', text: `Started in ${e.cwd}` }]
  if (e.type === 'result') {
    const cost = typeof e.total_cost_usd === 'number' ? ` · $${e.total_cost_usd.toFixed(2)}` : ''
    return [{ kind: e.is_error ? 'error' : 'note', text: `${e.subtype}${cost}` }]
  }
  if (e.type === 'error') return [{ kind: 'error', text: String(e.message) }]
  return []
}

export function TaskView({ task }: { task: TaskState }) {
  return (
    <article className={s.task}>
      <header className={s.header}>
        <h1>{task.prompt}</h1>
        <span className={s.meta}>
          <GitBranch /> fleet/{task.id} · {task.machineId} · {task.status}
        </span>
      </header>
      {task.events.flatMap(e =>
        lines(e).map(l => (
          <p key={`${e.uuid}${l.text}`} className={s[l.kind]}>
            {l.text}
          </p>
        )),
      )}
    </article>
  )
}
