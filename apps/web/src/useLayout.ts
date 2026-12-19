import type { AccountCommand } from '@machinefish/protocol'
import { useEffect, useState } from 'react'

/** `command`: a terminal that runs a sign-in or sign-out instead of a shell. `cwd`: where a terminal's shell starts. */
export type Block = { id: string; kind: 'terminal' | 'task'; target: string; command?: AccountCommand; cwd?: string }
type Column = { id: string; blocks: Block[] }

const MAX_COLUMNS = 3

// A reloaded block reattaches to its shell by key, so it mustn't carry a command to run again.
const withoutCommands = (key: string, value: unknown) => (key === 'command' ? undefined : value)
const load = (): Column[] => JSON.parse(localStorage.getItem('layout') ?? '[]')

/** Blocks tiled into columns, Wave-style: new blocks fill columns left to right, then stack in the shortest. */
export function useLayout() {
  const [columns, setColumns] = useState(load)
  const [focused, setFocused] = useState(() => localStorage.getItem('focused') ?? '')
  const [maximized, setMaximized] = useState(() => localStorage.getItem('maximized') ?? '')

  useEffect(() => localStorage.setItem('layout', JSON.stringify(columns, withoutCommands)), [columns])
  useEffect(() => localStorage.setItem('focused', focused), [focused])
  useEffect(() => localStorage.setItem('maximized', maximized), [maximized])

  /** `id` reopens a terminal's shell by its key, focusing its block if there is one. */
  function open(
    kind: Block['kind'],
    target: string,
    { id, command, cwd }: Partial<Pick<Block, 'id' | 'command' | 'cwd'>> = {},
  ) {
    // A task has one view, so reopening it focuses the existing block; other terminals are independent shells.
    const existing = columns
      .flatMap(c => c.blocks)
      .find(b => (id ? b.id === id : kind === 'task' && b.kind === kind && b.target === target))
    setMaximized('')
    if (existing) return setFocused(existing.id)
    const block = { id: id ?? crypto.randomUUID(), kind, target, command, cwd }
    setFocused(block.id)
    setColumns(cs => {
      if (cs.length < MAX_COLUMNS) return [...cs, { id: crypto.randomUUID(), blocks: [block] }]
      const shortest = cs.reduce((a, b) => (b.blocks.length < a.blocks.length ? b : a))
      return cs.map(c => (c === shortest ? { ...c, blocks: [...c.blocks, block] } : c))
    })
  }

  function close(id: string) {
    if (maximized === id) setMaximized('')
    setColumns(cs => cs.map(c => ({ ...c, blocks: c.blocks.filter(b => b.id !== id) })).filter(c => c.blocks.length))
  }

  const toggleMaximized = (id: string) => setMaximized(m => (m === id ? '' : id))

  return { columns, focused, setFocused, maximized, toggleMaximized, open, close }
}
