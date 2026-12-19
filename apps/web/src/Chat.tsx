import {
  CATALOG,
  findModel,
  type Image,
  type MachineState,
  type TaskEvent,
  type TaskState,
  unavailable,
} from '@machinefish/protocol'
import { ArrowUp, Mic, Square, X } from 'lucide-react'
import { type ReactNode, useContext, useEffect, useMemo, useRef, useState } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { type Content, contentOf, count, describe, MCP, modelOf, SUBAGENTS, textOf } from './activity'
import s from './Chat.module.css'
import { atPath, ChatTask, mentioned, type Picture, Pictures, picturesOf, Thumb } from './ChatImage'
import { DictationOff } from './DictationOff'
import { useDictation } from './dictation'
import { hub, network } from './hub'
import { ModelOptions } from './ModelOptions'
import { STARTS, Subagent, Workspace } from './Subagent'
import { GoalList, progress } from './Tasks'

type Result = { text: string; error: boolean; content: Content['content'] }
type Tool = { block: Content; result?: Result; steps: Row[] }
type Row =
  | { kind: 'prompt' | 'text' | 'note' | 'error'; key: string; text: string }
  | { kind: 'group'; key: string; tools: Tool[] }
  | { kind: 'images'; key: string; images: Picture[]; mine?: boolean }

// Runs of these collapse into one row, since each on its own says little.
type Phrase = [verb: string, one: string, many: string]
const SEARCH: Phrase = ['searched', 'pattern', 'patterns']
const READ_ONLY = new Map<string, Phrase>([
  ['Read', ['read', 'file', 'files']],
  ['Grep', SEARCH],
  ['Glob', SEARCH],
  ['LS', ['listed', 'folder', 'folders']],
])
const isReadOnly = (t: Tool) => READ_ONLY.has(t.block.name ?? '')
const WEB = new Set(['WebSearch', 'WebFetch'])
// The goal list above the composer shows what these calls amount to.
const TODOS = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet'])
const OUTPUT_LINES = 20

// Agent output is untrusted: react-markdown never renders raw HTML, links open outside the app, and images of a URL
// become links so a reply can't make the app fetch one on its own; an image's path is asked of the task's machine.
const GFM = [remarkGfm]
const MARKDOWN: Components = {
  a: ({ node: _, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
  img: ({ src, alt }) =>
    /^([a-z][\w+.-]*:|\/\/)/i.test(String(src)) ? (
      <a href={String(src)} target="_blank" rel="noreferrer">
        {alt || String(src)}
      </a>
    ) : (
      <Thumb picture={atPath(String(src))} />
    ),
  code: ({ node: _, className, children, ...props }) => {
    const lang = /language-(\S+)/.exec(className ?? '')?.[1]
    return (
      <>
        {lang && <span className={s.lang}>{lang}</span>}
        <code className={className} {...props}>
          {typeof children === 'string' ? children.replace(/\n$/, '') : children}
        </code>
      </>
    )
  },
}

const lineCount = (text = '') => (text.trimEnd() ? text.trimEnd().split('\n').length : 0)
const truncate = (text: string) => {
  const lines = text.split('\n')
  return lines.length > OUTPUT_LINES
    ? `${lines.slice(0, OUTPUT_LINES).join('\n')}\n… ${lines.length - OUTPUT_LINES} more lines`
    : text
}

// The hub's tools answer in JSON; name the workers they touched (with their status, from a list).
function workers(text: string) {
  try {
    const json = JSON.parse(text)
    const list: { id?: string; status?: string }[] = Array.isArray(json) ? json : [json]
    return list
      .filter(w => w?.id)
      .map(w => (Array.isArray(json) ? `${w.id} ${w.status ?? ''}`.trim() : w.id))
      .join(', ')
  } catch {
    return ''
  }
}

// A web search lists what it found as `Links: [{title, url}…]` ahead of its summary (Codex's too, as the agent
// translates them); as markdown, they're links to open.
const LINKS = /^Links: (\[.*\])$/m
function linksOf(text: string): { title?: unknown; url: string }[] | undefined {
  try {
    const links = JSON.parse(LINKS.exec(text)?.[1] ?? '')
    return Array.isArray(links) ? links.filter(l => typeof l?.url === 'string') : undefined
  } catch {
    return undefined
  }
}
// A page's title stays one plain link: on one line, its punctuation escaped so none of it reads as markdown.
const markdownLinks = (text: string) =>
  text.replace(LINKS, () =>
    (linksOf(text) ?? [])
      .map(l => {
        const title = String(l.title || l.url)
          .replace(/\s+/g, ' ')
          .replace(/[!-/:-@[-`{-~]/g, '\\$&')
        return `- [${title}](<${l.url.replace(/[<>\s]/g, encodeURIComponent)}>)`
      })
      .join('\n'),
  )

const toolCount = (rows: Row[]): number => rows.reduce((n, r) => n + (r.kind === 'group' ? r.tools.length : 0), 0)

// What a finished call amounted to, in a few characters.
function outcome({ block, result, steps }: Tool) {
  if (SUBAGENTS.has(block.name ?? '')) return count(toolCount(steps), 'tool use')
  if (!result) return ''
  const { text, error } = result
  // Not allowed: by the run's permissions, which nobody can grant mid-run, or by its hook.
  if (error && /requested permissions to use|^PreToolUse:\S+ hook error/.test(text)) return 'not allowed'
  if (error) return /Exit code (\d+)/.exec(text)?.[0].replace('Exit code', 'exit') ?? text.split('\n')[0]
  const links = WEB.has(block.name ?? '') && linksOf(text)
  if (links) return count(links.length, 'result')
  const ids = block.name?.startsWith(MCP) && workers(text)
  if (ids) return ids
  const input = block.input ?? {}
  const edits = { Edit: [input], MultiEdit: input.edits, Write: [{ new_string: input.content }] }[block.name ?? '']
  if (Array.isArray(edits)) {
    const sum = (key: string) => (edits as Record<string, string>[]).reduce((n, e) => n + lineCount(e[key]), 0)
    return `+${sum('new_string')} −${sum('old_string')}`
  }
  if (/^No (matches|files) found/.test(text)) return 'no matches'
  return (
    /^Fetched \S+ .*?\(HTTP (\d+[^,)]*)/.exec(text)?.[1] ??
    /^Found (\d+ \w+)/.exec(text)?.[1] ??
    count(lineCount(text), block.name === 'Glob' ? 'file' : 'line')
  )
}

const statusOf = (tools: Tool[], running: boolean) =>
  tools.some(t => t.result?.error) ? 'error' : tools.every(t => t.result) ? 'ok' : running ? 'running' : 'stopped'

function groupLabel(tools: Tool[]) {
  const tally = new Map<Phrase, number>()
  for (const t of tools) {
    const phrase = READ_ONLY.get(t.block.name ?? '') as Phrase
    tally.set(phrase, (tally.get(phrase) ?? 0) + 1)
  }
  const label = [...tally].map(([[verb, one, many], n]) => `${verb} ${count(n, one, many)}`).join(', ')
  return label[0].toUpperCase() + label.slice(1)
}

/** Turns the event stream into rows. A run of read-only tool calls shares one group, any other call gets its own;
 * a subagent's events carry its tool call's id as `parent_tool_use_id` and become that call's steps. */
function transcript(events: TaskEvent[]) {
  const results = new Map<string, Result>()
  const byParent = new Map<unknown, TaskEvent[]>()
  for (const e of events) {
    for (const c of contentOf(e))
      if (c.type === 'tool_result' && c.tool_use_id)
        results.set(c.tool_use_id, { text: textOf(c.content), error: !!c.is_error, content: c.content })
    const parent = e.parent_tool_use_id ?? null
    if (!byParent.has(parent)) byParent.set(parent, [])
    byParent.get(parent)?.push(e)
  }

  const rows = (list: TaskEvent[] = []) => {
    const out: Row[] = []
    for (const e of list) {
      const key = String(e.uuid)
      if (e.type === 'prompt') {
        if (e.text) out.push({ kind: 'prompt', key, text: String(e.text) })
        const sent = Array.isArray(e.images) ? e.images : []
        const images = sent.map(i => ({ name: String(i?.name), path: String(i?.file), sent: true }))
        if (images.length) out.push({ kind: 'images', key: `${key}images`, images, mine: true })
      } else if (e.type === 'error') out.push({ kind: 'error', key, text: String(e.message) })
      else if (e.type === 'pr') out.push({ kind: 'note', key, text: `Opened ${e.url}` })
      else if (e.type === 'closed') out.push({ kind: 'note', key, text: String(e.text) })
      // One key for all of a reply's partials, so each just updates the row.
      else if (e.type === 'partial' && e.text) out.push({ kind: 'text', key: 'partial', text: String(e.text) })
      // The hub's: the reply so far when its run ended.
      else if (e.interrupted)
        out.push(
          { kind: 'text', key, text: String(contentOf(e)[0]?.text) },
          { kind: 'note', key: `${key}stopped`, text: '(stopped)' },
        )
      else if (e.type === 'result') {
        // Codex reports neither turns nor cost.
        const turns = typeof e.num_turns === 'number' ? ` · ${e.num_turns} turns` : ''
        const cost = typeof e.total_cost_usd === 'number' ? ` · $${e.total_cost_usd.toFixed(2)}` : ''
        const text = `${String(e.subtype).replace('_', ' ')}${turns}${cost}`
        out.push({ kind: e.is_error ? 'error' : 'note', key, text })
      } else if (e.type === 'assistant')
        for (const [i, c] of contentOf(e).entries()) {
          if (c.type === 'text' && c.text) {
            out.push({ kind: 'text', key: `${key}${i}`, text: c.text })
            const named = mentioned(c.text)
            if (named.length) out.push({ kind: 'images', key: `${key}${i}images`, images: named })
          }
          if (c.type !== 'tool_use' || TODOS.has(c.name ?? '')) continue
          const id = c.id ?? ''
          const tool = {
            block: c,
            result: results.get(id),
            steps: SUBAGENTS.has(c.name ?? '') ? rows(byParent.get(id)) : [],
          }
          const last = out.at(-1)
          if (last?.kind === 'group' && isReadOnly(tool) && last.tools.every(isReadOnly)) last.tools.push(tool)
          else out.push({ kind: 'group', key: id, tools: [tool] })
          // Shown, not tucked into the call's details: a screenshot is usually what the call was for.
          const images = picturesOf(tool.result?.content, c.input?.file_path)
          if (images.length) out.push({ kind: 'images', key: `${id}images`, images })
        }
    }
    return out
  }
  return rows(byParent.get(null))
}

type StepProps = { status: string; name?: string; arg?: string; file?: boolean; outcome?: string; children: ReactNode }

function Step(props: StepProps) {
  return (
    <details className={s.step}>
      <summary>
        <span className={s.dot} data-status={props.status} role="img" aria-label={props.status} />
        <b>{props.name}</b>
        <span className={s.arg} title={props.arg}>
          {props.file ? <span className={s.file}>{props.arg?.split('/').at(-1)}</span> : props.arg}
        </span>
        <span className={s.outcome}>{props.outcome}</span>
      </summary>
      <div className={s.detail}>{props.children}</div>
    </details>
  )
}

function ToolStep({ tool, running }: { tool: Tool; running: boolean }) {
  const { block, result, steps } = tool
  if (STARTS.includes(block.name ?? '') && !result?.error)
    return <Subagent block={block} id={result && workers(result.text)} />
  return (
    <Step
      status={statusOf([tool], running)}
      {...describe(block)}
      file={typeof block.input?.file_path === 'string'}
      outcome={outcome(tool)}
    >
      {SUBAGENTS.has(block.name ?? '') ? (
        <Rows rows={steps} running={running} />
      ) : (
        <pre>{JSON.stringify(block.input, null, 2)}</pre>
      )}
      {result &&
        (WEB.has(block.name ?? '') && !result.error ? (
          <div className={s.text}>
            <Markdown remarkPlugins={GFM} components={MARKDOWN}>
              {markdownLinks(result.text)}
            </Markdown>
          </div>
        ) : (
          <pre className={result.error ? s.failed : undefined}>{truncate(result.text)}</pre>
        ))}
    </Step>
  )
}

function Rows({ rows, running }: { rows: Row[]; running: boolean }) {
  return rows.map(r =>
    r.kind === 'text' ? (
      <div key={r.key} className={s.text}>
        <Markdown remarkPlugins={GFM} components={MARKDOWN}>
          {r.text}
        </Markdown>
      </div>
    ) : r.kind === 'images' ? (
      <Pictures key={r.key} list={r.images} mine={r.mine} />
    ) : r.kind !== 'group' ? (
      <p key={r.key} className={s[r.kind]}>
        {r.text}
      </p>
    ) : r.tools.length === 1 ? (
      <ToolStep key={r.key} tool={r.tools[0]} running={running} />
    ) : (
      <Step key={r.key} status={statusOf(r.tools, running)} name={groupLabel(r.tools)}>
        {r.tools.map(t => (
          <ToolStep key={t.block.id} tool={t} running={running} />
        ))}
      </Step>
    ),
  )
}

type Usage = Partial<
  Record<'input_tokens' | 'output_tokens' | 'cache_creation_input_tokens' | 'cache_read_input_tokens', number>
>
const tokensOf = (u: Usage = {}) =>
  (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0)
const compact = new Intl.NumberFormat('en', { notation: 'compact' }).format

/** How full the model's context window is, as of its latest request: a Claude reply's input, or Codex's last request,
 * which the agent adds to its result. Hidden where the model's context size isn't known. Its tooltip adds up the
 * chat's tokens and cost: each Claude run reports its own, Codex the whole thread's so far and no cost. */
function ContextMeter({ task }: { task: TaskState }) {
  const size = findModel(modelOf(task))?.context
  let used: number | undefined
  let tokens = 0
  let cost = 0
  for (const e of task.events) {
    const usage = (e.message as { usage?: Usage } | undefined)?.usage
    if (e.type === 'assistant' && usage && !e.parent_tool_use_id) used = tokensOf(usage)
    if (e.type !== 'result') continue
    if (typeof e.context === 'number') used = e.context
    const run = tokensOf(e.usage as Usage) + ((e.usage as Usage)?.output_tokens ?? 0)
    tokens = task.cli === 'codex' ? run : tokens + run
    if (typeof e.total_cost_usd === 'number') cost += e.total_cost_usd
  }
  if (!size || used === undefined) return null
  const percent = Math.round((used / size) * 100)
  const spent = task.cli === 'codex' ? '' : ` · $${cost.toFixed(2)}`
  return (
    <span
      className={s.context}
      title={`Context: ${compact(used)} of ${compact(size)} tokens\nThis chat: ${compact(tokens)} tokens${spent}`}
    >
      <svg className={s.ring} viewBox="0 0 20 20" strokeWidth="4" aria-hidden="true">
        <circle cx="10" cy="10" r="8" />
        <circle
          className={percent >= 90 ? s.full : percent >= 75 ? s.high : undefined}
          cx="10"
          cy="10"
          r="8"
          pathLength={100}
          strokeDasharray={`${percent} 100`}
        />
      </svg>
      {percent}%
    </span>
  )
}

// What the hub passes on: 5 images of up to 10 MB each.
const MAX_IMAGES = 5
const MAX_BYTES = 10e6

/** What an `@` just before the caret may name in an orchestrator's chat: the models its machine runs and the online
 * machines. A mention stays plain text, which the orchestrator reads as where to run that work. */
function mentions(text: string, caret: number, machines: MachineState[], machine?: MachineState) {
  const q = /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, caret))?.[1].toLowerCase()
  if (q === undefined) return []
  return [
    ...CATALOG.filter(m => !machine || !unavailable(m, machine)).map(m => ({ id: m.id, hint: m.label })),
    ...machines.filter(m => m.online).map(m => ({ id: m.id, hint: 'machine' })),
  ].filter(o => `${o.id} ${o.hint}`.toLowerCase().includes(q))
}

// Scrolls the option into view in its list only: scrollIntoView would scroll the chat and block around it too.
function reveal(el: HTMLElement | null) {
  const list = el?.parentElement
  if (el && list)
    list.scrollTop = Math.min(
      Math.max(list.scrollTop, el.offsetTop + el.offsetHeight - list.clientHeight),
      el.offsetTop,
    )
}

type ComposerProps = { task: TaskState; focus: boolean; onSend?: (text: string) => boolean }

/** `onSend`: where a terminal session's chat sends its messages, rather than the task's run. */
function Composer({ task, focus, onSend }: ComposerProps) {
  const [text, setText] = useState('')
  const [images, setImages] = useState<(Image & { url: string })[]>([])
  const [dropping, setDropping] = useState(false)
  const [note, setNote] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)
  // Only as it opens, like a terminal: refocusing on every click into the block would cut short selecting text.
  const focusOnOpen = useRef(focus)
  useEffect(() => {
    if (focusOnOpen.current) field.current?.focus()
  }, [])
  const mic = useDictation(setText)
  const { machines } = useContext(Workspace)
  const machine = machines.find(m => m.id === task.machineId)
  // A terminal session takes the next message while it works.
  const running = task.status === 'running' && !onSend
  // Where the caret is while it may be after an `@`; unset once a mention is picked or dismissed.
  const [caret, setCaret] = useState<number>()
  const [active, setActive] = useState(0)
  const orchestrator = task.role === 'orchestrator' && !onSend
  const offers = orchestrator && caret !== undefined ? mentions(text, caret, machines, machine) : []
  const pick = (id: string) => {
    const before = text.slice(0, caret).replace(/@[^\s@]*$/, `@${id} `)
    setText(before + text.slice(caret))
    setCaret(undefined)
    requestAnimationFrame(() => field.current?.setSelectionRange(before.length, before.length))
  }
  const attach = (files: FileList) => {
    if (onSend) return setNote('Paste images into the terminal')
    const picked = [...files].filter(f => f.type.startsWith('image/'))
    setNote(picked.length < files.length ? 'Only images can be attached' : '')
    for (const file of picked) {
      if (file.size > MAX_BYTES) {
        setNote(`${file.name} is over 10 MB`)
        continue
      }
      const reader = new FileReader()
      reader.onload = () => {
        const url = String(reader.result)
        setImages(list =>
          [...list, { name: file.name, data: url.slice(url.indexOf(',') + 1), url }].slice(0, MAX_IMAGES),
        )
      }
      reader.readAsDataURL(file)
    }
  }
  const send = () => {
    const sent = images.map(({ name, data }) => ({ name, data }))
    if (!text.trim() && !sent.length) return
    if (!(onSend ? onSend(text) : hub.send({ t: 'task.send', id: task.id, prompt: text, images: sent }))) return
    mic.cancel()
    setText('')
    setImages([])
    setNote('')
  }
  return (
    <form
      className={dropping ? `${s.composer} ${s.dropping}` : s.composer}
      onDragOver={e => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDropping(true)
      }}
      onDragLeave={e => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false)
      }}
      onDrop={e => {
        e.preventDefault()
        setDropping(false)
        attach(e.dataTransfer.files)
      }}
      onSubmit={e => {
        e.preventDefault()
        if (running) hub.send({ t: 'task.stop', id: task.id })
        else send()
      }}
    >
      {images.length > 0 && (
        <div className={s.images}>
          {images.map((image, i) => (
            <button
              key={image.url}
              type="button"
              className={s.image}
              aria-label={`Remove ${image.name}`}
              title={`Remove ${image.name}`}
              onClick={() => setImages(list => list.filter((_, j) => j !== i))}
            >
              <img src={image.url} alt={image.name} />
              <X />
            </button>
          ))}
        </div>
      )}
      {offers.length > 0 && (
        <div className={s.mentions} role="listbox" aria-label="Models and machines">
          {offers.map((o, i) => (
            <div
              key={o.id}
              ref={i === active ? reveal : undefined}
              role="option"
              tabIndex={-1}
              aria-selected={i === active}
              onMouseDown={e => {
                e.preventDefault()
                pick(o.id)
              }}
            >
              @{o.id} <small>{o.hint}</small>
            </div>
          ))}
        </div>
      )}
      <textarea
        ref={field}
        value={text}
        rows={1}
        placeholder={
          mic.listening
            ? 'Listening…'
            : running
              ? 'Working… you can type the next message'
              : `Ask for changes${orchestrator ? ', @ for a model' : ''}`
        }
        onChange={e => {
          setText(e.target.value)
          setCaret(e.target.selectionStart)
          setActive(0)
        }}
        onSelect={e => setCaret(e.currentTarget.selectionStart)}
        onBlur={() => setCaret(undefined)}
        onPaste={e => {
          if (!e.clipboardData.files.length) return
          e.preventDefault()
          attach(e.clipboardData.files)
        }}
        onKeyDown={e => {
          const move = { ArrowDown: 1, ArrowUp: offers.length - 1 }[e.key]
          const picks = !e.shiftKey && !e.nativeEvent.isComposing
          if (offers.length && picks && (move || ['Enter', 'Tab', 'Escape'].includes(e.key))) {
            e.preventDefault()
            if (move) setActive((active + move) % offers.length)
            else if (e.key === 'Escape') setCaret(undefined)
            else pick((offers[active] ?? offers[0]).id)
            return
          }
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
          e.preventDefault()
          if (!running) send()
        }}
      />
      <div className={s.bar}>
        {!onSend && (
          <ModelOptions
            cli={task.cli ?? 'claude'}
            machine={machine}
            model={task.model}
            effort={task.effort}
            onChange={(model, effort) => hub.send({ t: 'task.model', id: task.id, model, effort })}
          />
        )}
        {!onSend && <ContextMeter task={task} />}
        <span className={s.hint}>{(!mic.settings && mic.error) || note}</span>
        <DictationOff open={!!mic.settings} onSettings={() => mic.settings?.()} onClose={mic.dismiss} />
        {mic.supported && (
          <button
            type="button"
            className={s.mic}
            aria-label={mic.listening ? 'Stop dictation' : 'Dictate'}
            aria-pressed={mic.listening}
            title={window.machinefish ? 'Dictate with macOS Dictation' : "Dictate (your browser's speech service)"}
            onClick={() => field.current && mic.toggle(field.current)}
          >
            <Mic />
          </button>
        )}
        <button
          type="submit"
          className={s.send}
          aria-label={running ? 'Stop' : 'Send'}
          title={running ? 'Stop the agent' : 'Send (Enter)'}
          disabled={!running && !text.trim() && !images.length}
        >
          {running ? <Square /> : <ArrowUp />}
        </button>
      </div>
    </form>
  )
}

/** A task's Claude Code stream-json events as a terminal-style transcript: prose, and one row per tool call.
 * `readOnly`: no composer, as for a terminal session's subagent. */
export function Chat({ readOnly, ...props }: ComposerProps & { readOnly?: boolean }) {
  const { task } = props
  const end = useRef<HTMLDivElement>(null)
  const { events } = task
  const rows = useMemo(() => transcript(events), [events])
  const live = events.findLast(e => e.type === 'partial')

  // Opens at the end and follows new output, a partial reply growing included, unless the reader scrolled up.
  const follow = useRef(true)
  useEffect(() => {
    if (events.length && follow.current) end.current?.scrollIntoView()
  }, [events])

  return (
    <div className={s.chat}>
      <div
        className={s.messages}
        onScroll={e => {
          const list = e.currentTarget
          follow.current = list.scrollHeight - list.scrollTop - list.clientHeight < 120
        }}
      >
        <ChatTask value={task.id}>
          <Rows rows={rows} running={task.status === 'running'} />
        </ChatTask>
        {task.status === 'running' && !live?.text && (
          <p className={s.working} aria-live="polite">
            <i className={s.dot} data-status="running" /> {live?.thinking ? 'Thinking…' : 'Working…'}
          </p>
        )}
        <div ref={end} />
      </div>
      {!!task.goals?.length && (
        <details className={s.goals} open>
          <summary className={s.progress}>
            Goals {progress(task.goals)}
            <span>{task.goals.find(g => g.status === 'in_progress')?.text}</span>
          </summary>
          <GoalList goals={task.goals} />
        </details>
      )}
      {task.closed ? (
        <p className={s.closed}>Closed: its worktree was removed</p>
      ) : (
        !readOnly && !network && <Composer {...props} />
      )}
    </div>
  )
}
