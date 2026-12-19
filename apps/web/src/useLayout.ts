import { useEffect, useState } from 'react'

export type Block = { id: string; kind: 'terminal' | 'task'; target: string }
type Column = { id: string; blocks: Block[] }

const MAX_COLUMNS = 3

const load = (): Column[] => JSON.parse(localStorage.getItem('layout') ?? '[]')

/** Blocks tiled into columns, Wave-style: new blocks fill columns left to right, then stack in the shortest. */
export function useLayout() {
  const [columns, setColumns] = useState(load)
  const [focused, setFocused] = useState('')
  const [maximized, setMaximized] = useState('')

  useEffect(() => localStorage.setItem('layout', JSON.stringify(columns)), [columns])

  function open(kind: Block['kind'], target: string) {
    // A task has one view, so reopening it focuses the existing block; terminals are independent shells.
    const existing = kind === 'task' && columns.flatMap(c => c.blocks).find(b => b.kind === kind && b.target === target)
    setMaximized('')
    if (existing) return setFocused(existing.id)
    const block = { id: crypto.randomUUID(), kind, target }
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
