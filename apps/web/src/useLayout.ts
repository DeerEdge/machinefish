import type { TerminalCommand } from '@machinefish/protocol'
import { useEffect, useState } from 'react'

/** `target`: a task's id, or the machine's id for the rest ('' for a browser). `command`: a terminal that runs a CLI
 * instead of a shell. `cwd`: where a terminal's shell starts. `session`: the terminal key of the Claude
 * session a session block shows as a chat, or, with `worker`, one of its subagents or background commands, titled
 * `title` once that's no longer listed, as a browser block is by its active tab's page's. `tabs`: the pages a browser
 * block's tabs show ('' for none), `tab` the one shown; `url`, its one page from before tabs, opens as its only tab.
 * `network`: the key of the joined hub a task's chat, a session or a machine lives on, unless it's this hub's. */
export type Block = {
  id: string
  kind: 'terminal' | 'task' | 'session' | 'machine' | 'browser'
  target: string
  network?: string
  command?: TerminalCommand
  cwd?: string
  session?: string
  worker?: string
  title?: string
  size?: number
  tabs?: string[]
  tab?: number
  url?: string
}
/** `size`, a column's or a block's: its share of the width, or of its column's height, as a weight against its
 * neighbours'. Unset is 1, so layouts saved before resizing, and blocks just opened, split evenly. */
type Column = { id: string; blocks: Block[]; size?: number }
/** Where a block dropped on another goes: above or below it, or into a new column left or right of its column. */
export type Side = 'top' | 'bottom' | 'left' | 'right'

/** The block showing a terminal session's chat, or a worker's. */
export const sessionBlock = (key: string, worker?: string) => `${key}/${worker ?? 'chat'}`

export const MAX_COLUMNS = 3

// A reloaded block reattaches to its shell by key, so it mustn't carry a command to run again.
export const attach = (command?: TerminalCommand): TerminalCommand | undefined =>
  typeof command === 'object'
    ? { cli: command.cli, action: 'attach', value: command.action === 'start' ? undefined : command.value }
    : undefined
const withoutCommands = (key: string, value: unknown) => (key === 'command' ? attach(value as TerminalCommand) : value)
type View = { columns: Column[]; focused: string; maximized: string }
// Plain HTTP on a LAN has getRandomValues but no randomUUID.
const blockId = () => crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join('-')
const EMPTY: View = { columns: [], focused: '', maximized: '' }
/** `links`: chats shown in another's view (models compared side by side), by the chat whose view it is. */
type Views = { current: string; views: Record<string, View>; links?: Record<string, string> }
// The layout from before views were per chat becomes the view of none.
const load = (): Views =>
  JSON.parse(localStorage.getItem('views') ?? 'null') ?? {
    current: '',
    views: {
      '': {
        columns: JSON.parse(localStorage.getItem('layout') ?? '[]'),
        focused: localStorage.getItem('focused') ?? '',
        maximized: localStorage.getItem('maximized') ?? '',
      },
    },
  }

/** Blocks tiled into columns, Wave-style: new blocks fill columns left to right, then stack in the shortest. Each chat
 * keeps its own view, named by `chatOf` (a task's top chat, a Claude session's key): opening a chat's block switches to
 * its view, as it was left; other blocks open in the view shown. */
export function useLayout(
  chatOf: (block: Pick<Block, 'kind' | 'target' | 'session' | 'network'>) => string | undefined,
) {
  const [state, setState] = useState(load)
  useEffect(() => localStorage.setItem('views', JSON.stringify(state, withoutCommands)), [state])
  const { columns, focused, maximized } = state.views[state.current] ?? EMPTY
  const update = (change: (view: View) => View, chat?: string) =>
    setState(s => {
      const current = chat ?? s.current
      // The view of no chat (the layout from before, or blocks opened before any chat) becomes the first chat's.
      const { '': none, ...views } = s.views
      const view = views[current] ?? none ?? EMPTY
      const next = change(view)
      return next === view && current === s.current ? s : { ...s, current, views: { ...views, [current]: next } }
    })

  /** `id` reopens a terminal's shell by its key, or a session's chat, focusing its block if there is one; `chat` names
   * the view to open it in instead of its own. */
  function open(
    kind: Block['kind'],
    target: string,
    {
      id,
      command,
      cwd,
      session,
      worker,
      title,
      network,
      url,
      chat,
    }: Partial<Omit<Block, 'kind' | 'target'>> & { chat?: string } = {},
  ) {
    const own = chatOf({ kind, target, session, network })
    if (chat && own) setState(s => ({ ...s, links: { ...s.links, [own]: chat } }))
    update(
      view => {
        // A task has one view, so reopening it focuses the existing block; other terminals are independent shells.
        const existing = view.columns
          .flatMap(c => c.blocks)
          .find(b =>
            id ? b.id === id : kind === 'task' && b.kind === kind && b.target === target && b.network === network,
          )
        if (existing) return { ...view, focused: existing.id, maximized: '' }
        const block = {
          id: id ?? blockId(),
          kind,
          target,
          network,
          command,
          cwd,
          session,
          worker,
          title,
          url,
        }
        const cs = view.columns
        const shortest = cs.reduce((a, b) => (b.blocks.length < a.blocks.length ? b : a), cs[0])
        return {
          focused: block.id,
          maximized: '',
          columns:
            cs.length < MAX_COLUMNS
              ? [...cs, { id: blockId(), blocks: [block] }]
              : cs.map(c => (c === shortest ? { ...c, blocks: [...c.blocks, block] } : c)),
        }
      },
      chat ?? (own && (state.links?.[own] ?? own)),
    )
  }

  /** Closes the block in every view; a view left empty goes, unless it's shown. */
  const close = (id: string) =>
    setState(s => {
      const views: Record<string, View> = {}
      for (const [chat, view] of Object.entries(s.views)) {
        const columns = view.columns
          .map(c => ({ ...c, blocks: c.blocks.filter(b => b.id !== id) }))
          .filter(c => c.blocks.length)
        if (columns.length || chat === s.current)
          views[chat] = { ...view, columns, maximized: view.maximized === id ? '' : view.maximized }
      }
      return { ...s, views }
    })
  /** Changes a block in every view, such as the page a browser block shows, so it's restored with the layout. */
  const edit = (id: string, fields: Partial<Block>) =>
    setState(s => {
      const views: Record<string, View> = {}
      for (const [chat, view] of Object.entries(s.views))
        views[chat] = {
          ...view,
          columns: view.columns.map(c => ({
            ...c,
            blocks: c.blocks.map(b => (b.id === id ? { ...b, ...fields } : b)),
          })),
        }
      return { ...s, views }
    })
  const setFocused = (id: string) => update(view => (view.focused === id ? view : { ...view, focused: id }))
  const toggleMaximized = (id: string) => update(view => ({ ...view, maximized: view.maximized === id ? '' : id }))

  /** Moves block `id` to `side` of block `to`; the two (or the new column and `to`'s) split the room `to` had. */
  const move = (id: string, to: string, side: Side) =>
    update(view => {
      const block = view.columns.flatMap(c => c.blocks).find(b => b.id === id)
      const columns = view.columns.map(c => ({ ...c, blocks: c.blocks.filter(b => b.id !== id) }))
      const at = columns.findIndex(c => c.blocks.some(b => b.id === to))
      if (!block || id === to || at < 0) return view
      const column = columns[at]
      if (side === 'left' || side === 'right') {
        const size = (column.size ?? 1) / 2
        const added = { id: blockId(), blocks: [{ ...block, size: undefined }], size }
        columns.splice(at, 1, ...(side === 'left' ? [added, { ...column, size }] : [{ ...column, size }, added]))
      } else {
        const blocks = column.blocks.flatMap(b => {
          if (b.id !== to) return [b]
          const size = (b.size ?? 1) / 2
          const pair = [
            { ...b, size },
            { ...block, size },
          ]
          return side === 'top' ? pair.reverse() : pair
        })
        columns[at] = { ...column, blocks }
      }
      return { ...view, columns: columns.filter(c => c.blocks.length) }
    })
  /** Sets the sizes of columns and blocks, by id. */
  const resize = (sizes: Record<string, number>) =>
    update(view => ({
      ...view,
      columns: view.columns.map(c => ({
        ...c,
        size: sizes[c.id] ?? c.size,
        blocks: c.blocks.map(b => ({ ...b, size: sizes[b.id] ?? b.size })),
      })),
    }))

  const blocks = Object.values(state.views).flatMap(v => v.columns.flatMap(c => c.blocks))

  return { columns, focused, setFocused, maximized, toggleMaximized, open, close, move, resize, edit, blocks }
}
