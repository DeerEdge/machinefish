import type { Handshake, MachineState, Settings, TaskState } from '@machinefish/protocol'
import { ArrowLeft, Cloud, Globe, Maximize2, Minimize2, Monitor, SquareTerminal, X } from 'lucide-react'
import { type CSSProperties, Fragment, useId, useRef, useState } from 'react'
import { AgentLogo } from './AgentLogo'
import { titleOf } from './activity'
import s from './Blocks.module.css'
import { Browser } from './Browser'
import { Hub, hub } from './hub'
import { MachinePanel } from './MachinePanel'
import { MachineCard } from './Machines'
import { SessionChat } from './SessionChat'
import { Workspace } from './Subagent'
import { TaskView } from './TaskView'
import { Terminal } from './Terminal'
import { type Block, MAX_COLUMNS, type Side, type useLayout } from './useLayout'
import type { Network } from './useMachinefish'

const cx = (...names: (string | false)[]) => names.filter(Boolean).join(' ')
// Sizes are flex weights, set inline as the only way to give each column or block its own.
const grow = (size = 1) => ({ '--grow': size }) as CSSProperties
// How much of a block's width, at either side, drops a block into a new column there rather than above or below it.
const EDGE = 0.25
const BLOCK_TYPE = 'application/x-machinefish-block'

type Layout = ReturnType<typeof useLayout>
type Props = {
  back?: () => void
  requests: Handshake[]
  layout: Layout
  tasks: TaskState[]
  machines: MachineState[]
  networks: Network[]
  settings: Settings
  onStart: () => void
}
type Drag = { id: string; to?: string; side?: Side }
type Sized = { id: string; size?: number }

/** The gap between two columns (`vertical`) or two stacked blocks, dragged or arrowed to share their room differently. */
function Resizer({ a, b, vertical, resize }: { a: Sized; b: Sized; vertical: boolean; resize: Layout['resize'] }) {
  const start = useRef<{ at: number; sizes: number[] }>(undefined)
  const [wa, wb] = [a.size ?? 1, b.size ?? 1]
  const measure = (el: Element) =>
    [el.previousElementSibling, el.nextElementSibling].map(
      e => e?.getBoundingClientRect()[vertical ? 'width' : 'height'] ?? 0,
    )
  // Moves the gap `by` pixels from where the two measured `[pa, pb]`. Each keeps its minimum unless the two haven't
  // room for both, and the pair keeps its total weight, so other columns or blocks keep theirs.
  const shift = (el: Element, [pa, pb]: number[], by: number) => {
    const token = getComputedStyle(el).getPropertyValue(vertical ? '--column-min' : '--block-min')
    const min = Math.min(parseFloat(token), (pa + pb) / 2)
    const px = Math.min(Math.max(pa + by, min), pa + pb - min)
    resize({ [a.id]: ((wa + wb) * px) / (pa + pb), [b.id]: ((wa + wb) * (pa + pb - px)) / (pa + pb) })
  }
  const pos = (e: { clientX: number; clientY: number }) => (vertical ? e.clientX : e.clientY)
  return (
    <hr
      tabIndex={0}
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      aria-valuenow={Math.round((100 * wa) / (wa + wb))}
      aria-label={vertical ? 'Resize columns' : 'Resize blocks'}
      className={cx(s.resizer, vertical && s.vertical)}
      onPointerDown={e => {
        e.currentTarget.setPointerCapture(e.pointerId)
        start.current = { at: pos(e), sizes: measure(e.currentTarget) }
      }}
      onPointerMove={e => start.current && shift(e.currentTarget, start.current.sizes, pos(e) - start.current.at)}
      onLostPointerCapture={() => {
        start.current = undefined
      }}
      onKeyDown={e => {
        const sign = { [vertical ? 'ArrowLeft' : 'ArrowUp']: -1, [vertical ? 'ArrowRight' : 'ArrowDown']: 1 }[e.key]
        if (!sign) return
        e.preventDefault()
        const sizes = measure(e.currentTarget)
        shift(e.currentTarget, sizes, (sign * (sizes[0] + sizes[1])) / 20)
      }}
    />
  )
}

function BlockView({
  block,
  back,
  requests,
  layout,
  tasks,
  machines,
  networks,
  settings,
  onStart,
  drag,
  setDrag,
}: Props & { block: Block; drag?: Drag; setDrag: (drag?: Drag) => void }) {
  // Another hub's chat, session or machine, as that hub's view shows it, and talked to through it.
  const from = block.network ? networks.find(n => n.key === block.network) : undefined
  const own = block.network ? (from ?? { tasks: [], machines: [], settings: {} }) : { tasks, machines, settings }
  const task = block.kind === 'task' ? own.tasks.find(t => t.id === block.target) : undefined
  // A third computer's machine shared into that hub isn't this computer's to use; this computer's own is.
  const usable = (id: string) =>
    !own.machines.some(m => m.id === id && m.peer) || machines.some(m => m.id === id && !m.peer)
  const machine = own.machines.find(m => m.id === block.target)
  const session = block.kind === 'session' ? machine?.sessions?.find(t => t.key === block.session) : undefined
  // Why this computer may only see another hub's chat or session, as that hub's checks on its view decide: it never
  // gets terminals, and gets chats only as each computer shares with the other.
  const why = !from
    ? undefined
    : block.kind === 'session'
      ? `${from.name} doesn't let other computers type into its terminals`
      : !task
        ? undefined
        : !from.mutual
          ? `this computer and ${from.name} don't both share`
          : !(from.trusted || task.peer)
            ? `${from.name} hasn't given this computer Full trust`
            : !usable(task.machineId)
              ? `${task.machineId} is shared with ${from.name}, not this computer`
              : undefined
  const worker = session?.workers.find(w => w.id === block.worker)
  const isMax = !back && layout.maximized === block.id
  const header = useRef<HTMLElement>(null)
  const title = useId()
  const pages = block.tabs ?? [block.url ?? '']
  return (
    // Named by its title, so each block is a region of its own to assistive tech.
    <section
      aria-labelledby={title}
      className={cx(s.block, layout.focused === block.id && s.focused, isMax && s.max)}
      onPointerDown={() => layout.setFocused(block.id)}
      style={grow(block.size)}
      data-drop={drag?.to === block.id ? drag.side : undefined}
      // Only the header moves the block, not text or images dragged inside it.
      onDragStart={e => {
        if (e.target !== header.current) return
        e.dataTransfer.setData(BLOCK_TYPE, block.id)
        setDrag({ id: block.id })
      }}
      onDragEnd={() => setDrag(undefined)}
      onDragOver={e => {
        if (!drag || drag.id === block.id) return
        e.preventDefault()
        const r = e.currentTarget.getBoundingClientRect()
        const x = (e.clientX - r.left) / r.width
        // A new column fits if there's room for one, or if the dragged block leaves its own column empty.
        const split =
          layout.columns.length < MAX_COLUMNS ||
          layout.columns.some(c => c.blocks.length === 1 && c.blocks[0].id === drag.id)
        const edge = split && (x < EDGE ? 'left' : x > 1 - EDGE && 'right')
        const side = edge || (e.clientY - r.top < r.height / 2 ? 'top' : 'bottom')
        if (drag.to !== block.id || drag.side !== side) setDrag({ ...drag, to: block.id, side })
      }}
      onDragLeave={e => {
        if (drag?.to === block.id && !e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag({ id: drag.id })
      }}
      // Caught on the way down, so a chat's or terminal's own drop handling doesn't take a block for files.
      onDropCapture={e => {
        if (drag?.to !== block.id || !drag.side) return
        e.preventDefault()
        e.stopPropagation()
        layout.move(drag.id, block.id, drag.side)
        // The dragged block may have moved to another column and been mounted anew, so its drag end goes unheard.
        setDrag(undefined)
      }}
    >
      <header ref={header} className={s.header} draggable={!back}>
        {back && (
          <button type="button" aria-label="Back" onClick={back}>
            <ArrowLeft />
          </button>
        )}
        {block.kind === 'machine' ? (
          <Monitor />
        ) : block.kind === 'browser' ? (
          <Globe />
        ) : typeof block.command === 'object' ? (
          <Cloud />
        ) : block.kind === 'terminal' || worker?.job ? (
          <SquareTerminal />
        ) : (
          <AgentLogo agent={task?.cli ?? 'claude'} />
        )}
        <span id={title} className={s.title}>
          {block.kind === 'machine'
            ? 'Machine'
            : block.kind === 'browser'
              ? block.title || 'Browser'
              : block.kind === 'terminal'
                ? typeof block.command === 'object'
                  ? block.title
                  : (block.command ?? 'Terminal')
                : block.kind === 'session'
                  ? ((block.worker ? worker?.description : session?.name) ?? block.title ?? 'Session')
                  : ((task && titleOf(task)) ?? 'Task')}
        </span>
        <span className={s.host}>
          {block.kind === 'browser'
            ? URL.parse(pages[block.tab ?? 0] ?? '')?.host
            : `${task?.machineId ?? block.target}${from && from.name !== task?.machineId ? ` · ${from.name}` : ''}`}
        </span>
        {why && (
          <span className={s.readOnly} title={`Read only: ${why}`}>
            read only
          </span>
        )}
        {back && task && (
          <>
            <span>{requests.some(r => r.taskId === task.id) ? 'Needs you' : task.status}</span>
            {!why && task.status === 'running' && (
              <button
                type="button"
                className={s.stop}
                onClick={() => (from?.hub ?? hub).send({ t: 'task.stop', id: task.id })}
              >
                Stop
              </button>
            )}
          </>
        )}
        {!back && (
          <button
            type="button"
            aria-label={isMax ? 'Restore' : 'Maximize'}
            title={isMax ? 'Restore the sidebar and other blocks' : 'Fill the window with this block'}
            onClick={() => layout.toggleMaximized(block.id)}
          >
            {isMax ? <Minimize2 /> : <Maximize2 />}
          </button>
        )}
        {(!back || !task) && (
          <button
            type="button"
            aria-label="Close"
            title="Close"
            onClick={() => {
              if (block.kind === 'terminal') hub.send({ t: 'term.kill', machineId: block.target, key: block.id })
              layout.close(block.id)
              back?.()
            }}
          >
            <X />
          </button>
        )}
      </header>
      <div className={s.body}>
        {block.kind === 'machine' ? (
          machine && from ? (
            <MachineCard m={{ ...machine, from: from.name }} />
          ) : machine ? (
            <MachinePanel
              m={machine}
              start={{ machines, tasks, settings, onStart }}
              onRun={command => layout.open('terminal', machine.id, { command })}
            />
          ) : (
            <p className={s.empty}>This machine is no longer on the hub.</p>
          )
        ) : block.kind === 'browser' ? (
          <Browser
            tabs={pages}
            tab={block.tab ?? 0}
            title={block.title}
            focus={layout.focused === block.id}
            onChange={fields => layout.edit(block.id, fields)}
            onFocus={() => layout.setFocused(block.id)}
            covered={!!drag}
          />
        ) : block.kind === 'terminal' ? (
          <Terminal
            machineId={block.target}
            shellKey={block.id}
            command={block.command}
            cwd={block.cwd}
            focus={layout.focused === block.id}
          />
        ) : block.kind === 'session' && (from || !block.network) ? (
          <Hub value={from?.hub ?? hub}>
            <SessionChat
              machineId={block.target}
              machine={machine}
              shellKey={block.session ?? ''}
              worker={block.worker}
              focus={layout.focused === block.id}
              readOnly={why && `Read only: ${why}`}
            />
          </Hub>
        ) : task ? (
          <Hub value={from?.hub ?? hub}>
            <Workspace
              value={{
                tasks: own.tasks,
                machines: own.machines,
                open: id => layout.open('task', id, { network: block.network }),
                onStart: from ? undefined : onStart,
              }}
            >
              <TaskView
                task={task}
                branch={own.machines
                  .find(m => m.id === task.machineId && m.online)
                  ?.branches?.find(b => b.id === task.id)}
                access={
                  own.machines.some(m => m.id === task.machineId && m.peer)
                    ? undefined
                    : own.settings.access?.[task.machineId]
                }
                focus={layout.focused === block.id}
                readOnly={why && `Read only: ${why}`}
              />
            </Workspace>
          </Hub>
        ) : (
          <p className={s.empty}>{from?.error ?? 'This task is no longer on the hub.'}</p>
        )}
      </div>
    </section>
  )
}

export function Blocks(props: Props) {
  const { columns, maximized, resize } = props.layout
  const [drag, setDrag] = useState<Drag>()
  if (props.back) {
    const block = columns.flatMap(c => c.blocks).find(b => b.id === props.layout.focused)
    return block ? (
      <BlockView key={block.id} block={block} {...props} setDrag={setDrag} />
    ) : (
      <button type="button" onClick={props.back}>
        Back
      </button>
    )
  }
  return (
    // Hidden, not unmounted, while another block is maximized, so terminals keep their shells.
    <div className={cx(s.grid, !!maximized && s.maximized)}>
      {columns.map((c, i) => (
        <Fragment key={c.id}>
          {i > 0 && <Resizer a={columns[i - 1]} b={c} vertical resize={resize} />}
          <div className={cx(s.column, c.blocks.some(b => b.id === maximized) && s.max)} style={grow(c.size)}>
            {c.blocks.map((b, j) => (
              <Fragment key={b.id}>
                {j > 0 && <Resizer a={c.blocks[j - 1]} b={b} vertical={false} resize={resize} />}
                <BlockView block={b} {...props} drag={drag} setDrag={setDrag} />
              </Fragment>
            ))}
          </div>
        </Fragment>
      ))}
    </div>
  )
}
