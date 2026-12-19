import type { TaskEvent, TaskState } from '@machinefish/protocol'
import {
  ArrowUp,
  Bot,
  Check,
  FilePen,
  FileText,
  Globe,
  LoaderCircle,
  type LucideIcon,
  Search,
  Square,
  SquareTerminal,
  Wrench,
  X,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import s from './Chat.module.css'
import { hub } from './hub'

type Content = {
  type: string
  id?: string
  text?: string
  name?: string
  input?: Record<string, unknown>
  tool_use_id?: string
  content?: string | { text?: string }[]
  is_error?: boolean
}
type Result = { text: string; error: boolean }

const icons: Record<string, LucideIcon> = {
  Bash: SquareTerminal,
  Read: FileText,
  Edit: FilePen,
  MultiEdit: FilePen,
  Write: FilePen,
  Grep: Search,
  Glob: Search,
  WebFetch: Globe,
  WebSearch: Globe,
  Task: Bot,
  Agent: Bot,
}
const OUTPUT_LINES = 20

// The one argument that identifies a tool call (the command, the file…), not the whole input.
const summarize = (input: Record<string, unknown> = {}) =>
  String(input.command ?? input.file_path ?? input.pattern ?? input.url ?? input.description ?? '')
const contentOf = (e: TaskEvent) => ((e.message as { content?: Content[] } | undefined)?.content ?? []) as Content[]
const textOf = (c: Content['content']) => (typeof c === 'string' ? c : (c ?? []).map(p => p.text ?? '').join('\n'))
const truncate = (text: string) => {
  const lines = text.split('\n')
  return lines.length > OUTPUT_LINES
    ? `${lines.slice(0, OUTPUT_LINES).join('\n')}\n… ${lines.length - OUTPUT_LINES} more lines`
    : text
}

function Tool({ block, result, running }: { block: Content; result?: Result; running: boolean }) {
  const Icon = icons[block.name ?? ''] ?? Wrench
  return (
    <details className={s.tool}>
      <summary>
        <Icon />
        <b>{block.name}</b>
        <span className={s.arg}>{summarize(block.input)}</span>
        {result ? (
          result.error ? (
            <X className={s.failed} />
          ) : (
            <Check />
          )
        ) : (
          running && <LoaderCircle className={s.spin} />
        )}
      </summary>
      <pre>{JSON.stringify(block.input, null, 2)}</pre>
      {result && <pre className={result.error ? s.failed : undefined}>{truncate(result.text)}</pre>}
    </details>
  )
}

function Composer({ task }: { task: TaskState }) {
  const [text, setText] = useState('')
  const running = task.status === 'running'
  const send = () => {
    if (text.trim() && hub.send({ t: 'task.send', id: task.id, prompt: text })) setText('')
  }
  return (
    <form
      className={s.composer}
      onSubmit={e => {
        e.preventDefault()
        if (running) hub.send({ t: 'task.stop', id: task.id })
        else send()
      }}
    >
      <textarea
        value={text}
        rows={1}
        placeholder={running ? 'Working… you can type the next message' : 'Ask for changes'}
        onChange={e => setText(e.target.value)}
        onKeyDown={e => {
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
          e.preventDefault()
          if (!running) send()
        }}
      />
      <button type="submit" aria-label={running ? 'Stop' : 'Send'}>
        {running ? <Square /> : <ArrowUp />}
      </button>
    </form>
  )
}

/** A task's Claude Code stream-json events rendered as a conversation. */
export function Chat({ task }: { task: TaskState }) {
  const end = useRef<HTMLDivElement>(null)
  const results = new Map<string, Result>()
  for (const e of task.events)
    for (const c of contentOf(e))
      if (c.type === 'tool_result' && c.tool_use_id)
        results.set(c.tool_use_id, { text: textOf(c.content), error: !!c.is_error })

  // Follow new output, but only if the reader is already at the bottom.
  const count = task.events.length
  useEffect(() => {
    const list = end.current?.parentElement
    if (count && list && list.scrollHeight - list.scrollTop - list.clientHeight < 120) end.current?.scrollIntoView()
  }, [count])

  return (
    <div className={s.chat}>
      <div className={s.messages}>
        {task.events.map(e => {
          if (e.type === 'prompt')
            return (
              <p key={String(e.uuid)} className={s.user}>
                {String(e.text)}
              </p>
            )
          if (e.type === 'assistant')
            return contentOf(e).map(c =>
              c.type === 'tool_use' ? (
                <Tool key={c.id} block={c} result={results.get(c.id ?? '')} running={task.status === 'running'} />
              ) : c.type === 'text' && c.text ? (
                <p key={`${e.uuid}${c.text}`} className={s.text}>
                  {c.text}
                </p>
              ) : null,
            )
          if (e.type === 'result') {
            const cost = typeof e.total_cost_usd === 'number' ? ` · $${e.total_cost_usd.toFixed(2)}` : ''
            return (
              <p key={String(e.uuid)} className={e.is_error ? s.error : s.note}>
                {String(e.subtype).replace('_', ' ')} · {String(e.num_turns)} turns{cost}
              </p>
            )
          }
          if (e.type === 'error')
            return (
              <p key={String(e.uuid)} className={s.error}>
                {String(e.message)}
              </p>
            )
          if (e.type === 'pr')
            return (
              <p key={String(e.uuid)} className={s.note}>
                Opened {String(e.url)}
              </p>
            )
          return null
        })}
        <div ref={end} />
      </div>
      <Composer task={task} />
    </div>
  )
}
