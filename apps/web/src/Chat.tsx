import {
  type Answers,
  CATALOG,
  CLOUDS,
  type Cli,
  findModel,
  type Image,
  type MachineState,
  QUEUE_FULL,
  queueFits,
  type TaskEvent,
  type TaskState,
  unavailable,
} from '@machinefish/protocol'
import { ArrowUp, GitFork, ListPlus, ListTodo, Mic, Pencil, Repeat, Square, X } from 'lucide-react'
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import Markdown, { type Components, type Options } from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import 'katex/dist/katex.min.css'
import { AgentLogo } from './AgentLogo'
import {
  type Content,
  contentOf,
  count,
  describe,
  firstLine,
  loopLine,
  MCP,
  modelOf,
  SUBAGENTS,
  spanOf,
  textOf,
  titleOf,
} from './activity'
import s from './Chat.module.css'
import {
  atPath,
  ChatTask,
  fit,
  Gallery,
  IMAGE_FILE,
  mentioned,
  type Picture,
  Pictures,
  picturesOf,
  Thumb,
} from './ChatImage'
import { Doing } from './Doing'
import { useDictation } from './dictation'
import { draftOf, setDraft, useDraft } from './drafts'
import { Hub, hub, onPhone } from './hub'
import { browse, isLocal, localUrl, OnMachine } from './local'
import { ModelOptions } from './ModelOptions'
import { MAC } from './Search'
import { STARTS, Subagent, Workspace } from './Subagent'
import { GoalList, progress } from './Tasks'
import { touchKeyboard, useCompact } from './useCompact'
import { Now } from './useMachinefish'

type Result = { text: string; error: boolean; content: Content['content'] }
type Tool = { block: Content; result?: Result; steps: Row[] }
type Row =
  | { kind: 'prompt' | 'text' | 'note' | 'error'; key: string; text: string; label?: string }
  | { kind: 'group'; key: string; tools: Tool[] }
  | { kind: 'images'; key: string; images: Picture[]; mine?: boolean }
  | { kind: 'cloud'; key: string; cli: Cli }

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
// How near its top a chat loads the page before.
const TOP = 200

// Agent output is untrusted: react-markdown never renders raw HTML and links open outside the app. Images on the web
// load without saying where from (agents can fetch any URL anyway), other URLs stay links, and an image's path is
// asked of the task's machine.
const GFM: Options['remarkPlugins'] = [remarkGfm, [remarkMath, { singleDollarTextMath: false }]]
const MATH = [rehypeKatex]
// Prices ("$5 and $10") aren't math: as in pandoc, inline $…$ has no space just inside either dollar and no digit
// after it. Those become $$…$$, which remark-math reads as inline math, and other single dollars stay text; code is
// left alone.
const INLINE_MATH = /(?<![\\$\w])\$(?![\s$])((?:\\.|[^$\\\n])+?)(?<![\s\\])\$(?![\d$])/g
const math = (text: string) =>
  text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, i) =>
      // A line of its own $$…$$ is display math, which remark-math wants with $$ on lines of their own.
      i % 2
        ? part
        : part.replace(/^[ \t]*\$\$([^\n]+?)\$\$[ \t]*$/gm, '$$$$\n$1\n$$$$').replace(INLINE_MATH, '$$$$$1$$$$'),
    )
    .join('')
const URL_SCHEME = /^([a-z][\w+.-]*:|\/\/)/i
/** A link opens outside the app, one to localhost at the machine the chat runs on. */
function Link(props: ComponentProps<'a'>) {
  const hub = useContext(Hub)
  const machine = useContext(OnMachine)
  const { href } = props
  return (
    <a
      {...props}
      href={href}
      target="_blank"
      rel="noreferrer"
      onClick={e => {
        if (!isLocal(href) || onPhone) return
        e.preventDefault()
        e.stopPropagation()
        localUrl(href, machine, hub).then(browse, () => {})
      }}
    />
  )
}
const MARKDOWN: Components = {
  // A paragraph of nothing but images is a gallery.
  p: ({ node, children }) =>
    node?.children.every(c => (c.type === 'text' ? !c.value.trim() : c.type === 'element' && c.tagName === 'img')) ? (
      <Gallery>{children}</Gallery>
    ) : (
      <p>{children}</p>
    ),
  // A link to an image file on the chat's machine, which wouldn't open, shows the image after its text.
  a: ({ node: _, ...props }) =>
    props.href && IMAGE_FILE.test(props.href) && !URL_SCHEME.test(props.href) ? (
      <>
        {props.children} <Thumb picture={atPath(props.href)} />
      </>
    ) : (
      <Link {...props} />
    ),
  img: ({ src, alt }) =>
    /^https:\/\//i.test(String(src)) ? (
      <img
        className={s.web}
        src={String(src)}
        alt={alt}
        title={alt}
        referrerPolicy="no-referrer"
        loading="lazy"
        onLoad={fit}
        onError={fit}
      />
    ) : URL_SCHEME.test(String(src)) ? (
      <a href={String(src)} target="_blank" rel="noreferrer">
        {alt || String(src)}
      </a>
    ) : (
      <Thumb picture={atPath(String(src))} />
    ),
  code: ({ node: _, className, children, ...props }) => {
    const lang = /language-(\S+)/.exec(className ?? '')?.[1]
    // Agents often write a server's address as code.
    if (isLocal(children) && !/\s/.test(children))
      return (
        <Link href={children}>
          <code>{children}</code>
        </Link>
      )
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
        const label = typeof e.label === 'string' ? e.label : undefined
        if (e.text) out.push({ kind: 'prompt', key, text: String(e.text), label })
        const sent: { name?: unknown; file?: unknown }[] = Array.isArray(e.images) ? e.images : []
        // The hub keeps attached images to show; other files only by name.
        const images = sent.filter(i => i?.file).map(i => ({ name: String(i.name), path: String(i.file), sent: true }))
        if (images.length) out.push({ kind: 'images', key: `${key}images`, images, mine: true })
        const files = sent.filter(i => !i?.file).map(i => String(i?.name))
        if (files.length) out.push({ kind: 'note', key: `${key}files`, text: `Attached ${files.join(', ')}` })
      } else if (e.type === 'error') out.push({ kind: 'error', key, text: String(e.message) })
      else if (e.type === 'pr') out.push({ kind: 'note', key, text: `Opened ${e.url}` })
      // The agent's `note`: what /clear did.
      else if (e.type === 'closed' || e.type === 'note') out.push({ kind: 'note', key, text: String(e.text) })
      else if (e.type === 'cloud') {
        const cli = e.cli as Cli
        if (e.ready) out.push({ kind: 'note', key, text: `${CLOUDS[cli]} is ready` })
        // The note takes the card's place.
        else if (events.findLast(o => o.type === 'cloud' && o.cli === cli) === e) out.push({ kind: 'cloud', key, cli })
      } else if (e.subtype === 'compact_boundary') out.push({ kind: 'note', key, text: 'Compacted the conversation' })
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

type Question = { question?: unknown; header?: unknown; multiSelect?: unknown; options?: unknown }
/** Answers the AskUserQuestion call `id` that a terminal session's Claude waits on. */
type Answer = (id: string, answers: Answers) => boolean
const Answering = createContext<Answer | undefined>(undefined)

/** Each question's answer, from the call's result, which Claude Code words as `…: "question"="answer", "question"=
 * "answer". …`; the next question, else the last quote, ends an answer, which may hold quotes of its own. */
function answersOf(text: string, questions: string[]) {
  return questions.map((q, i) => {
    const start = text.indexOf(`"${q}"="`)
    if (start < 0) return undefined
    const from = start + q.length + 4
    const next = i + 1 < questions.length ? text.indexOf(`", "${questions[i + 1]}"="`, from) : -1
    return text.slice(from, next >= 0 ? next : text.lastIndexOf('"'))
  })
}

/** An AskUserQuestion call as its questions and options, with what was picked once answered; until then a terminal
 * session's chat may answer it, as picking in the terminal would. */
function Questions({ tool: { block, result } }: { tool: Tool }) {
  const questions = ((block.input?.questions ?? []) as Question[]).filter(q => q && typeof q === 'object')
  const answer = useContext(Answering)
  const [picks, setPicks] = useState<number[][]>(() => questions.map(() => []))
  const [sent, setSent] = useState(false)
  const given =
    result && !result.error
      ? answersOf(
          result.text,
          questions.map(q => String(q.question)),
        )
      : []
  // Once: the agent says so if it couldn't.
  const open = !result && !sent && answer
  const pick = (i: number, n: number, multi: boolean) =>
    setPicks(p => p.with(i, !multi ? [n] : p[i].includes(n) ? p[i].filter(m => m !== n) : [...p[i], n]))
  return (
    <div className={s.questions}>
      {questions.map((q, i) => {
        const options: { label?: unknown; description?: unknown }[] = Array.isArray(q.options) ? q.options : []
        const labels = options.map(o => String(o?.label))
        const chosen = given[i]?.split(', ') ?? []
        return (
          <div key={String(q.question)} className={s.question}>
            <p>
              {!!q.header && <span className={s.chip}>{String(q.header)}</span>} {String(q.question)}
            </p>
            {options.map((o, n) => (
              <button
                key={labels[n]}
                type="button"
                className={s.option}
                disabled={!open}
                aria-pressed={picks[i].includes(n + 1) || chosen.includes(labels[n])}
                onClick={() => pick(i, n + 1, !!q.multiSelect)}
              >
                <b>{labels[n]}</b>
                {!!o?.description && <span>{String(o.description)}</span>}
              </button>
            ))}
            {/* Typed rather than picked. */}
            {given[i] && !chosen.every(c => labels.includes(c)) && <p className={s.answer}>{given[i]}</p>}
          </div>
        )
      })}
      {result?.error && <p className={s.failed}>{firstLine(result.text)}</p>}
      {!result && answer && (
        <p className={s.answer}>
          <button
            type="button"
            className={s.submit}
            disabled={!open || picks.some(p => !p.length)}
            onClick={() =>
              setSent(
                answer(
                  String(block.id),
                  picks.map((p, i) => (questions[i].multiSelect ? p : p[0])),
                ),
              )
            }
          >
            Answer
          </button>
          {sent && 'Sending…'}
        </p>
      )}
    </div>
  )
}

function ToolStep({ tool, running }: { tool: Tool; running: boolean }) {
  const { block, result, steps } = tool
  if (block.name === 'AskUserQuestion' && Array.isArray(block.input?.questions)) return <Questions tool={tool} />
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
          <Prose text={markdownLinks(result.text)} />
        ) : (
          <pre className={result.error ? s.failed : undefined}>{truncate(result.text)}</pre>
        ))}
    </Step>
  )
}

/** A message the user sent, which they may edit or fork. An edit goes as the next message, saying what it replaces,
 * since neither CLI can rewind a session headless. A fork is a new chat on this one's machine, folder and model that
 * starts from its branch, with the message as its prompt and, as `@chat:`, this chat's last answer. */
function Prompt({ task, text }: { task: TaskState; text: string }) {
  const [draft, setDraft] = useState<string>()
  const field = useRef<HTMLTextAreaElement>(null)
  const editing = draft !== undefined
  useEffect(() => {
    if (editing) field.current?.focus()
  }, [editing])
  const idle = task.status !== 'running'
  const { onStart } = useContext(Workspace)
  const hub = useContext(Hub)
  const fork = () =>
    hub.send({
      t: 'task.start',
      machineId: task.machineId,
      repo: task.repo,
      prompt: `${text}\n\n(Forked from @chat:${task.id}; this worktree starts from its branch.)`,
      model: task.model,
      effort: task.effort,
      fast: task.fast,
      cloud: task.cloud,
      ref: `machinefish/${task.id}`,
    }) && onStart?.()
  if (!editing)
    return (
      <>
        <p className={s.prompt}>{text}</p>
        <span className={s.actions}>
          <button
            type="button"
            disabled={!idle}
            title="Send an edited copy as the next message"
            onClick={() => setDraft(text)}
          >
            <Pencil /> Edit
          </button>
          <button type="button" title="Start a new chat with this message, from this chat's branch" onClick={fork}>
            <GitFork /> Fork
          </button>
        </span>
      </>
    )
  return (
    <form
      className={`${s.prompt} ${s.edit}`}
      onSubmit={e => {
        e.preventDefault()
        const prompt = `Instead of my earlier message "${firstLine(text).slice(0, 200)}":\n\n${draft}`
        if (idle && draft.trim() && hub.send({ t: 'task.send', id: task.id, prompt })) setDraft(undefined)
      }}
    >
      <textarea
        ref={field}
        aria-label="Edit message"
        value={draft}
        onChange={e => setDraft(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Escape') setDraft(undefined)
          if (e.key !== 'Enter' || touchKeyboard() || e.shiftKey || e.nativeEvent.isComposing) return
          e.preventDefault()
          e.currentTarget.form?.requestSubmit()
        }}
      />
      <span>
        <button type="button" onClick={() => setDraft(undefined)}>
          Cancel
        </button>
        <button type="submit" disabled={!idle || !draft.trim()}>
          Send
        </button>
      </span>
    </form>
  )
}

/** Offers to set up a cloud the chat's agent wanted to use; only on this computer's own hub, whose Settings it opens. */
function CloudCard({ cli }: { cli: Cli }) {
  const own = useContext(Hub) === hub
  return (
    <section className={s.cloud} aria-label={CLOUDS[cli]}>
      <AgentLogo agent={cli} />
      <span>{CLOUDS[cli]} isn&apos;t set up</span>
      {own && !onPhone && (
        <button type="button" onClick={() => (location.hash = `cloud-${cli}`)}>
          Set up cloud
        </button>
      )}
    </section>
  )
}

// A component of its own, so a chat's earlier replies aren't parsed again with each event.
const Prose = ({ text }: { text: string }) => (
  <div className={s.text}>
    <Markdown remarkPlugins={GFM} rehypePlugins={MATH} components={MARKDOWN}>
      {math(text)}
    </Markdown>
  </div>
)

/** `task`: the chat's, when its messages may be edited and forked. */
function Rows({ rows, running, task }: { rows: Row[]; running: boolean; task?: TaskState }) {
  return rows.map(r =>
    r.kind === 'prompt' && r.label ? (
      // One the hub sent by itself, a loop's run or its agents' reports: by its name, opening to what it said.
      <details key={r.key} className={s.sent}>
        <summary className={s.label}>
          {r.label.startsWith('Loop') && <Repeat className={s.small} />}
          {r.label}
        </summary>
        <p className={s.prompt}>{r.text}</p>
      </details>
    ) : r.kind === 'prompt' && task ? (
      <Prompt key={r.key} task={task} text={r.text} />
    ) : r.kind === 'text' ? (
      <Prose key={r.key} text={r.text} />
    ) : r.kind === 'images' ? (
      <Pictures key={r.key} list={r.images} mine={r.mine} />
    ) : r.kind === 'cloud' ? (
      <CloudCard key={r.key} cli={r.cli} />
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
 * which the agent adds to its result. Hidden where the model's context size isn't known. Its tooltip has the chat's
 * tokens and, for Claude, cost, as the hub adds them up: a long chat's older events may not be loaded. */
function ContextMeter({ task }: { task: TaskState }) {
  const size = findModel(modelOf(task))?.context
  let used: number | undefined
  for (const e of task.events) {
    const usage = (e.message as { usage?: Usage } | undefined)?.usage
    if (e.type === 'assistant' && usage && !e.parent_tool_use_id) used = tokensOf(usage)
    if (e.type === 'result' && typeof e.context === 'number') used = e.context
  }
  if (!size || used === undefined) return null
  const percent = Math.round((used / size) * 100)
  const { tokens = 0, cost } = task.spend ?? {}
  const spent = task.cli === 'codex' || cost === undefined ? '' : ` · $${cost.toFixed(2)}`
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

// What the hub passes on: 5 files of up to 10 MB each.
const MAX_FILES = 5
const MAX_BYTES = 10e6

// What `/` offers. Each but those in ARGS, which take more, runs as it's picked; the chat runs those, /stop
// and /merge itself, and turns /verify into a message; the rest go as typed (Claude Code runs /compact, the agent
// /clear), like any other `/…`.
const COMMANDS = [
  ['compact', 'summarize the chat so far, to free up context'],
  ['clear', 'start a new session in this worktree'],
  ['model', 'pick the model for the next message'],
  ['loop', 'repeat a prompt: /loop 10m <prompt>, /loop <prompt> at its own pace, /loop stop'],
  ['backlog', 'goals to work through one after the other while you are away, one per line'],
  ['stop', 'stop the agent'],
  ['merge', "merge this chat's branch into the checked-out one"],
  ['verify', 'have a verifier check this branch'],
]
const ARGS = ['model', 'loop', 'backlog']
const VERIFY =
  'Commit your work, then check your branch with start_verifier, wait for its verdict and tell me what it found.'

type Offer = { label: string; hint: string; insert: string; run?: boolean }
type Context = { task: TaskState; tasks: TaskState[]; files: string[]; machines: MachineState[]; orchestrator: boolean }

// In order, not necessarily together: `chtsx` finds Chat.tsx.
function fuzzy(q: string, path: string) {
  let i = 0
  for (const c of path.toLowerCase()) if (c === q[i]) i++
  return i === q.length
}

/** What the text before the caret may go on with: a command at its start, or a model after /model; after an `@`, a
 * file in the worktree or another chat, whose last answer the hub adds to the message, and in an orchestrator's chat
 * the models its machine runs and the online machines, which it reads as where to run that work. */
function suggest(before: string, { task, tasks, files, machines, orchestrator }: Context): Offer[] {
  const machine = machines.find(m => m.id === task.machineId)
  const runs = CATALOG.filter(m => !machine || !unavailable(m, machine))
  const model = /^\/model (\S*)$/.exec(before)?.[1]
  if (model !== undefined)
    return runs
      .filter(m => m.cli === (task.cli ?? 'claude') && m.id.includes(model))
      .map(m => ({ label: `/model ${m.id}`, hint: m.label, insert: `/model ${m.id}`, run: true }))
  const command = /^\/(\w*)$/.exec(before)?.[1]
  // Only an orchestrator has start_verifier; Codex compacts on its own, and its exec mode has no /compact.
  const offered = (name: string) => (name !== 'verify' || orchestrator) && (name !== 'compact' || task.cli !== 'codex')
  if (command !== undefined)
    return COMMANDS.filter(([name]) => name.startsWith(command) && offered(name)).map(([name, hint]) => ({
      label: `/${name}`,
      hint,
      insert: ARGS.includes(name) ? `/${name} ` : `/${name}`,
      run: !ARGS.includes(name),
    }))
  const q = /(?:^|\s)@([^\s@]*)$/.exec(before)?.[1].toLowerCase()
  if (q === undefined) return []
  const has = (o: { id: string; hint: string }) => `${o.id} ${o.hint}`.toLowerCase().includes(q)
  const targets = orchestrator
    ? [
        ...runs.map(m => ({ id: m.id, hint: m.label })),
        ...machines.filter(m => m.online).map(m => ({ id: m.id, hint: 'machine' })),
      ].filter(has)
    : []
  // Paths that have it all together first; files before chats, whose prompts mention files too.
  const paths = files
    .filter(f => fuzzy(q, f))
    .sort((a, b) => Number(!a.toLowerCase().includes(q)) - Number(!b.toLowerCase().includes(q)))
    .map(f => ({ id: f, hint: '' }))
  const chats = tasks.filter(t => t.id !== task.id).map(t => ({ id: `chat:${t.id}`, hint: firstLine(titleOf(t)) }))
  return [...targets, ...paths, ...chats.filter(has)]
    .slice(0, 100)
    .map(o => ({ label: `@${o.id}`, hint: o.hint, insert: `@${o.id} ` }))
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

type ComposerProps = {
  task: TaskState
  focus: boolean
  draft?: string
  onSend?: (text: string, images: Image[]) => boolean
}

/** `onSend`: where a terminal session's chat sends its messages, rather than the task's run; `draft`: what its unsent
 * text is kept under, as such a task has no id. */
function Composer({ task, focus, onSend, ...props }: ComposerProps) {
  const draft = props.draft ?? task.id
  const { text, images } = useDraft(draft)
  const setText = (text: string) => setDraft(draft, { text })
  const [dropping, setDropping] = useState(false)
  const [note, setNote] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)
  // Only as it opens, like a terminal: refocusing on every click into the block would cut short selecting text.
  const compact = useCompact()
  const focusOnOpen = useRef(focus && !compact)
  useEffect(() => {
    if (focusOnOpen.current) field.current?.focus()
  }, [])
  const mic = useDictation(draft)
  const { machines, tasks } = useContext(Workspace)
  const hub = useContext(Hub)
  const machine = machines.find(m => m.id === task.machineId)
  const branch = machine?.branches?.find(b => b.id === task.id)
  // A terminal session takes the next message while it works.
  const running = task.status === 'running' && !onSend
  const { loop } = task
  const now = useContext(Now)
  // Where the caret is while it may be after an `@` or a `/`; unset once a suggestion is picked or dismissed.
  const [caret, setCaret] = useState<number>()
  const [active, setActive] = useState(0)
  const orchestrator = task.role === 'orchestrator' && !onSend
  const before = onSend || caret === undefined ? undefined : text.slice(0, caret)
  // Asked for each time the @ menu opens, as the agent adds files.
  const [files, setFiles] = useState<string[]>([])
  const mentioning = before !== undefined && /(?:^|\s)@[^\s@]*$/.test(before)
  useEffect(() => {
    if (!mentioning) return
    const off = hub.on(msg => {
      if (msg.t === 'files' && msg.id === task.id) setFiles(msg.files)
    })
    hub.send({ t: 'files', id: task.id })
    return off
  }, [hub, mentioning, task.id])
  const offers = before === undefined ? [] : suggest(before, { task, tasks, files, machines, orchestrator })
  const pick = (o: Offer) => {
    if (o.run) return send(o.insert)
    const head = o.insert.startsWith('/') ? o.insert : (before ?? '').replace(/@[^\s@]*$/, o.insert)
    setText(head + text.slice(caret))
    setCaret(head.length)
    setActive(0)
    requestAnimationFrame(() => field.current?.setSelectionRange(head.length, head.length))
  }
  /** Runs a command the chat handles itself, returning what to tell the user; undefined for any other text. The chat
   * shows a stop, and the hub's notice how a merge went. */
  const perform = (name: string, arg: string) => {
    if (name === 'stop') {
      hub.send({ t: 'task.stop', id: task.id })
      return running ? '' : 'Not running'
    }
    if (name === 'model') {
      const m = findModel(arg)
      if (m?.cli !== (task.cli ?? 'claude'))
        return `Not a ${task.cli === 'codex' ? 'Codex' : 'Claude Code'} model: ${arg}`
      hub.send({ t: 'task.model', id: task.id, model: m.id, effort: task.effort, fast: task.fast })
      return `From the next message: ${m.label}`
    }
    if (name === 'loop') {
      const [first] = arg.split(/\s+/)
      const every = spanOf(first)
      const prompt = every ? arg.slice(first.length).trim() : arg
      if (!arg)
        return loop ? loopLine(loop, running, now) : 'No loop: /loop 10m <prompt>, or /loop <prompt> at its own pace'
      if (arg === 'stop') hub.send({ t: 'task.loop', id: task.id })
      else if (!prompt) return `What should run every ${first}? /loop ${first} <prompt>`
      else hub.send({ t: 'task.loop', id: task.id, loop: { prompt, every } })
      return arg === 'stop' && !loop ? 'No loop to stop' : ''
    }
    if (name === 'backlog') {
      const add = arg.split('\n').flatMap(l => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim() || [])
      if (!add.length) return 'What should it do? /backlog <goal>, one per line'
      hub.send({ t: 'task.backlog', id: task.id, add })
      return ''
    }
    if (name === 'merge') {
      if (running || !branch) return running ? 'Merge once it finishes' : 'No branch to merge'
      hub.send({ t: 'branch.merge', machineId: task.machineId, repo: branch.repo, id: task.id })
      return ''
    }
  }
  const attach = (picked: FileList) => {
    setNote('')
    for (const file of picked) {
      // A terminal's Claude takes images only, by their paths.
      if (onSend && !IMAGE_FILE.test(file.name)) {
        setNote(`${file.name} is not an image`)
        continue
      }
      if (file.size > MAX_BYTES) {
        setNote(`${file.name} is over 10 MB`)
        continue
      }
      const reader = new FileReader()
      reader.onload = () => {
        const url = String(reader.result)
        const image = { name: file.name, data: url.slice(url.indexOf(',') + 1), url }
        setDraft(draft, { images: [...draftOf(draft).images, image].slice(0, MAX_FILES) })
      }
      reader.readAsDataURL(file)
    }
  }
  const queue = onSend ? [] : (task.queue ?? [])
  const goals = loop?.goals ?? []
  const ideas = (!onSend && task.ideas) || []
  // The backlog's numbered, then what its agent offers to add to it.
  const waiting = [...goals.map((g, i) => ({ ...g, n: i + 1 })), ...ideas.map(i => ({ ...i, n: undefined }))]
  const offline = !onSend && machine?.online === false
  // A running Claude reads a message between its steps, unless others wait to go first; Codex's runs take none.
  const steers = running && !task.cloud && task.cli !== 'codex' && !queue.length && !!machine?.steers
  // `now`: into a running Claude's turn rather than the queue, which shows what waits.
  const send = (typed = text, now = false) => {
    const [, name = '', arg = ''] = /^\/(\w+)\s*(.*)$/s.exec(typed.trim()) ?? []
    const said = onSend ? undefined : perform(name, arg.trim())
    if (said !== undefined) {
      mic.cancel()
      setText('')
      return setNote(said)
    }
    const prompt = name === 'verify' && orchestrator ? VERIFY : typed
    const sent = images.map(({ name, data }) => ({ name, data }))
    if (!prompt.trim() && !sent.length) return
    // Behind any still waiting, so they go in order, and while its machine is offline, until it's back. They wait on
    // the hub as text, so files go once they're out.
    const queueing = running || queue.length > 0 || offline
    if (queueing && sent.length) return setNote('Attach files once the queue is out')
    if (queueing && !queueFits(queue, prompt)) return setNote(QUEUE_FULL)
    // A slash command waits for the next run, judged as typed: /verify expands into text the hub can't tell apart.
    const ok = onSend
      ? onSend(prompt, sent)
      : hub.send(
          queueing
            ? { t: steers && now && !name ? 'task.steer' : 'task.queue', id: task.id, prompt }
            : { t: 'task.send', id: task.id, prompt, images: sent },
        )
    if (!ok) return
    mic.cancel()
    setDraft(draft, { text: '', images: [] })
    setNote('')
  }
  // Back into the box, before what's typed there, to send again once edited.
  const edit = (q: { id: string; prompt: string }) => {
    hub.send({ t: 'task.unqueue', id: task.id, item: q.id })
    setText(text ? `${q.prompt}\n${text}` : q.prompt)
    field.current?.focus()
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
      {loop && (
        <div className={s.loop}>
          {loop.goals ? <ListTodo className={s.small} /> : <Repeat className={s.small} />}
          <span title={loop.prompt}>{loopLine(loop, running, now)}</span>
          <button
            type="button"
            className={s.queueButton}
            title={loop.paused ? 'Carry on' : 'Hold it; a run in progress finishes'}
            onClick={() => hub.send({ t: 'task.loop', id: task.id, paused: !loop.paused })}
          >
            {loop.paused ? 'Resume' : 'Pause'}
          </button>
          <button
            type="button"
            className={s.queueButton}
            title="End it; a run in progress finishes"
            onClick={() => hub.send({ t: 'task.loop', id: task.id })}
          >
            Stop
          </button>
        </div>
      )}
      {waiting.length > 0 && (
        <div className={s.queue}>
          {ideas.length > 0 && !goals.length && <p>Suggested next</p>}
          {waiting.map(q => (
            <div key={q.id} className={s.queued}>
              {q.n && <b>{q.n}</b>}
              <span title={q.prompt}>{q.prompt}</span>
              {!q.n && (
                <button
                  type="button"
                  className={s.queueButton}
                  title="Add to the backlog, which goes once the chat is idle"
                  onClick={() => hub.send({ t: 'task.backlog', id: task.id, add: [q.prompt], drop: q.id })}
                >
                  Add
                </button>
              )}
              <button
                type="button"
                className={s.queueButton}
                aria-label={q.n ? 'Remove from the backlog' : 'Dismiss the suggestion'}
                title={q.n ? 'Remove' : 'Dismiss'}
                onClick={() => hub.send({ t: 'task.backlog', id: task.id, drop: q.id })}
              >
                <X />
              </button>
            </div>
          ))}
        </div>
      )}
      {queue.length > 0 && (
        <div className={s.queue}>
          <p>
            {queue.length} queued · sent in order when {offline ? `${task.machineId} is back online` : 'it finishes'}
            {running && (
              <button
                type="button"
                className={s.queueButton}
                title="Stop this run and send the queued messages; the agents it started keep working"
                onClick={() => hub.send({ t: 'task.stop', id: task.id, own: true })}
              >
                Send now
              </button>
            )}
          </p>
          {queue.map((q, i) => (
            <div key={q.id} className={s.queued}>
              <b>{i + 1}</b>
              <span title={q.prompt}>{q.prompt}</span>
              <button
                type="button"
                className={s.queueButton}
                aria-label="Edit queued message"
                title="Edit"
                onClick={() => edit(q)}
              >
                <Pencil />
              </button>
              <button
                type="button"
                className={s.queueButton}
                aria-label="Remove queued message"
                title="Remove"
                onClick={() => hub.send({ t: 'task.unqueue', id: task.id, item: q.id })}
              >
                <X />
              </button>
            </div>
          ))}
        </div>
      )}
      {images.length > 0 && (
        <div className={s.images}>
          {images.map((image, i) => (
            <button
              key={image.url}
              type="button"
              className={s.image}
              aria-label={`Remove ${image.name}`}
              title={`Remove ${image.name}`}
              onClick={() => setDraft(draft, { images: images.filter((_, j) => j !== i) })}
            >
              {image.url.startsWith('data:image/') ? (
                <img src={image.url} alt={image.name} />
              ) : (
                <span className={s.attached}>{image.name}</span>
              )}
              <X />
            </button>
          ))}
        </div>
      )}
      {offers.length > 0 && (
        <div className={s.mentions} role="listbox" aria-label="Suggestions">
          {offers.map((o, i) => (
            <div
              key={o.label}
              ref={i === active ? reveal : undefined}
              role="option"
              tabIndex={-1}
              aria-selected={i === active}
              onMouseDown={e => {
                e.preventDefault()
                pick(o)
              }}
            >
              {o.label} <small>{o.hint}</small>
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
            : running && touchKeyboard()
              ? 'Working… Queue a message'
              : steers
                ? `Working… Enter queues for when it finishes, ${MAC ? '⌥' : 'Alt+'}Enter sends now`
                : running
                  ? 'Working… Enter queues the next message'
                  : `Ask for changes${compact || onSend ? '' : ', @ to mention, / for commands'}`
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
          if (e.key === 'Enter' && touchKeyboard()) return
          const move = { ArrowDown: 1, ArrowUp: offers.length - 1 }[e.key]
          const picks = !e.shiftKey && !e.nativeEvent.isComposing
          if (offers.length && picks && (move || ['Enter', 'Tab', 'Escape'].includes(e.key))) {
            e.preventDefault()
            if (move) setActive((active + move) % offers.length)
            else if (e.key === 'Escape') setCaret(undefined)
            else pick(offers[active] ?? offers[0])
            return
          }
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
          e.preventDefault()
          send(text, e.altKey)
        }}
      />
      <div className={s.bar}>
        {!onSend && (
          <ModelOptions
            cli={task.cli ?? 'claude'}
            machine={machine}
            model={task.model}
            effort={task.effort}
            fast={task.fast}
            onChange={(model, effort, fast) => hub.send({ t: 'task.model', id: task.id, model, effort, fast })}
          />
        )}
        {!onSend && <ContextMeter task={task} />}
        <span className={s.hint}>{mic.error || mic.status || note}</span>
        {mic.supported && (
          <button
            type="button"
            className={s.mic}
            aria-label={mic.listening ? 'Stop dictation' : 'Dictate'}
            aria-pressed={mic.listening}
            title={
              window.machinefish ? 'Dictate (transcribed on this computer)' : "Dictate (your browser's speech service)"
            }
            onClick={mic.toggle}
          >
            <Mic />
          </button>
        )}
        {running && !onSend && text.trim() && (
          <button
            type="button"
            className={compact ? s.queueButton : s.mic}
            aria-label="Queue"
            title="Queue for when it finishes (Enter)"
            onClick={() => send(text)}
          >
            {compact ? 'Queue' : <ListPlus />}
          </button>
        )}
        {compact && steers && text.trim() && (
          <button type="button" onClick={() => send(text, true)}>
            Steer
          </button>
        )}
        {(!compact || !running) && (
          <button
            type="submit"
            className={s.send}
            aria-label={running ? 'Stop' : 'Send'}
            title={running ? `Stop the agent${queue.length ? '; the queued messages go next' : ''}` : 'Send (Enter)'}
            disabled={!running && !text.trim() && !images.length}
          >
            {running ? <Square /> : <ArrowUp />}
          </button>
        )}
      </div>
    </form>
  )
}

type First = { row: Element | null; y: number }
/** Notes where a chat's first row is, and asks for older events near its top. */
function seen(list: HTMLElement, first: RefObject<First>, onTop?: () => void) {
  const row = list.firstElementChild
  first.current = { row, y: row?.getBoundingClientRect().top ?? 0 }
  if (list.scrollTop < TOP) onTop?.()
}

/** A task's Claude Code stream-json events as a terminal-style transcript: prose, and one row per tool call.
 * `readOnly`: no composer, as for a terminal session's subagent, or, as another hub's chat, why not in its place.
 * `onTop`: the reader reached the top, where older events would be. `onAnswer`: where a terminal session's chat
 * answers the question its Claude waits on. */
export function Chat({
  readOnly,
  onTop,
  onAnswer,
  ...props
}: ComposerProps & { readOnly?: boolean | string; onTop?: () => void; onAnswer?: Answer }) {
  const { task } = props
  const end = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const { events } = task
  const rows = useMemo(() => transcript(events), [events])

  // Opens at the end and follows new output, a partial reply growing included, unless the reader scrolled up. Rows
  // loaded above leave the first one shown where it was (not every browser anchors scrolling itself), and a chat at
  // or not yet filled to its top asks for more.
  const follow = useRef(true)
  const first = useRef<First>({ row: null, y: 0 })
  const top = useRef(onTop)
  useLayoutEffect(() => {
    top.current = onTop
  })
  useLayoutEffect(() => {
    const el = list.current
    if (!el) return
    const { row, y } = first.current
    if (row?.isConnected && row !== el.firstElementChild) el.scrollTop += row.getBoundingClientRect().top - y
    if (events.length && follow.current) end.current?.scrollIntoView()
    seen(el, first, top.current)
  }, [events])

  return (
    <div className={s.chat}>
      <div
        ref={list}
        className={s.messages}
        onScroll={e => {
          const list = e.currentTarget
          follow.current = list.scrollHeight - list.scrollTop - list.clientHeight < 120
          seen(list, first, onTop)
        }}
      >
        <OnMachine value={task.machineId}>
          <ChatTask value={task.id}>
            <Answering value={readOnly ? undefined : onAnswer}>
              <Rows
                rows={rows}
                running={task.status === 'running'}
                task={readOnly || props.onSend || task.closed ? undefined : task}
              />
            </Answering>
          </ChatTask>
        </OnMachine>
        {task.status === 'running' && <Doing task={task} />}
        <div ref={end} />
      </div>
      {/* Done once every goal is and the run has ended; the Tasks view keeps the list. */}
      {!!task.goals?.length && (task.status === 'running' || task.goals.some(g => g.status !== 'completed')) && (
        <details className={s.goals} open>
          <summary className={s.progress}>
            Goals {progress(task.goals)}
            <span>{task.goals.find(g => g.status === 'in_progress')?.text}</span>
          </summary>
          <GoalList goals={task.goals} compact />
          {task.goals.length > 5 && <div className={s.goalsHint}>{task.goals.length} goals · scroll to see all</div>}
        </details>
      )}
      {task.closed ? (
        <p className={s.closed}>Closed: its worktree was removed</p>
      ) : (
        !readOnly && <Composer {...props} />
      )}
      {typeof readOnly === 'string' && !task.closed && <p className={s.readOnly}>{readOnly}</p>}
    </div>
  )
}
