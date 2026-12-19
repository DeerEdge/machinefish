import { Check, ChevronDown } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import s from './Menu.module.css'

type Props = {
  label: string
  value: string
  options: [value: string, name: string][]
  onChange: (value: string) => void
}

/** A button showing the chosen option; its menu opens above it (below when there's no room), so it stays in the window
 * from a composer at the bottom. A popover gives Escape, click-outside and focus return. */
export function Menu({ label, value, options, onChange }: Props) {
  const id = useId()
  const menu = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const close = () => menu.current?.hidePopover()
  return (
    <span className={s.anchor}>
      <button
        type="button"
        className={s.button}
        popoverTarget={id}
        aria-haspopup="menu"
        aria-expanded={open}
        title={label}
      >
        {(options.find(([v]) => v === value) ?? options[0])[1]}
        <ChevronDown />
      </button>
      <div
        ref={menu}
        id={id}
        popover="auto"
        role="menu"
        aria-label={label}
        className={s.menu}
        onToggle={e => {
          setOpen(e.newState === 'open')
          if (e.newState === 'open') menu.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus()
        }}
        onKeyDown={e => {
          if (e.key === 'Tab') return close()
          const items = [...e.currentTarget.children] as HTMLElement[]
          const at = items.indexOf(document.activeElement as HTMLElement)
          const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[e.key]
          if (next === undefined) return
          e.preventDefault()
          items.at(next % items.length)?.focus()
        }}
      >
        {options.map(([v, name]) => (
          <button
            key={v}
            type="button"
            role="menuitemradio"
            aria-checked={v === value}
            tabIndex={-1}
            onClick={() => {
              onChange(v)
              close()
            }}
          >
            {name}
            {v === value && <Check />}
          </button>
        ))}
      </div>
    </span>
  )
}
