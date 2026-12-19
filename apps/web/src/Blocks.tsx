import type { MachineState, TaskState } from '@machinefish/protocol'
import { Maximize2, Minimize2, SquareTerminal, X } from 'lucide-react'
import { AgentLogo } from './AgentLogo'
import { titleOf } from './activity'
import s from './Blocks.module.css'
import { hub } from './hub'
import { SessionChat } from './SessionChat'
import { Workspace } from './Subagent'
import { TaskView } from './TaskView'
import { Terminal } from './Terminal'
import type { Block, useLayout } from './useLayout'

const cx = (...names: (string | false)[]) => names.filter(Boolean).join(' ')

type Props = { layout: ReturnType<typeof useLayout>; tasks: TaskState[]; machines: MachineState[]; onStart: () => void }

function BlockView({ block, layout, tasks, machines, onStart }: Props & { block: Block }) {
  const task = block.kind === 'task' ? tasks.find(t => t.id === block.target) : undefined
  const machine = machines.find(m => m.id === block.target)
  const session = block.kind === 'session' ? machine?.sessions?.find(t => t.key === block.session) : undefined
  const worker = session?.workers.find(w => w.id === block.worker)
  const isMax = layout.maximized === block.id
  return (
    <section
      className={cx(s.block, layout.focused === block.id && s.focused, isMax && s.max)}
      onPointerDown={() => layout.setFocused(block.id)}
    >
      <header className={s.header}>
        {block.kind === 'terminal' || worker?.job ? <SquareTerminal /> : <AgentLogo agent={task?.cli ?? 'claude'} />}
        <span className={s.title}>
          {block.kind === 'terminal'
            ? (block.command ?? 'Terminal')
            : block.kind === 'session'
              ? ((block.worker ? worker?.description : session?.name) ?? block.title ?? 'Session')
              : ((task && titleOf(task)) ?? 'Task')}
        </span>
        <span className={s.host}>{task?.machineId ?? block.target}</span>
        <button
          type="button"
          aria-label={isMax ? 'Restore' : 'Maximize'}
          title={isMax ? 'Restore the sidebar and other blocks' : 'Fill the window with this block'}
          onClick={() => layout.toggleMaximized(block.id)}
        >
          {isMax ? <Minimize2 /> : <Maximize2 />}
        </button>
        <button
          type="button"
          aria-label="Close"
          title="Close"
          onClick={() => {
            if (block.kind === 'terminal') hub.send({ t: 'term.kill', machineId: block.target, key: block.id })
            layout.close(block.id)
          }}
        >
          <X />
        </button>
      </header>
      <div className={s.body}>
        {block.kind === 'terminal' ? (
          <Terminal
            machineId={block.target}
            shellKey={block.id}
            command={block.command}
            cwd={block.cwd}
            focus={layout.focused === block.id}
          />
        ) : block.kind === 'session' ? (
          <SessionChat
            machineId={block.target}
            machine={machine}
            shellKey={block.session ?? ''}
            worker={block.worker}
            focus={layout.focused === block.id}
          />
        ) : task ? (
          <Workspace value={{ tasks, machines, open: id => layout.open('task', id), onStart }}>
            <TaskView
              task={task}
              branch={machines.find(m => m.id === task.machineId && m.online)?.branches?.find(b => b.id === task.id)}
              focus={layout.focused === block.id}
            />
          </Workspace>
        ) : (
          <p className={s.empty}>This task is no longer on the hub.</p>
        )}
      </div>
    </section>
  )
}

export function Blocks(props: Props) {
  const { columns, maximized } = props.layout
  return (
    // Hidden, not unmounted, while another block is maximized, so terminals keep their shells.
    <div className={cx(s.grid, !!maximized && s.maximized)}>
      {columns.map(c => (
        <div key={c.id} className={cx(s.column, c.blocks.some(b => b.id === maximized) && s.max)}>
          {c.blocks.map(b => (
            <BlockView key={b.id} block={b} {...props} />
          ))}
        </div>
      ))}
    </div>
  )
}
