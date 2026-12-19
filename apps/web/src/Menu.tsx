import { Check, ChevronDown } from 'lucide-react'
import { Fragment, useId, useRef, useState } from 'react'
import s from './Menu.module.css'

/** `group`: the heading it's listed under, with the other options that share it; `hint`: a line on what it is;
 * `off`: why it can't be picked. */
export type Option = [value: string, name: string, more?: { group?: string; hint?: string; off?: string }]

type Props = {
  label: string
  value: string
  options: Option[]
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
          const item = (state: string) => menu.current?.querySelector<HTMLElement>(`[role="menuitemradio"]${state}`)
          if (e.newState === 'open') (item('[aria-checked="true"]:not(:disabled)') ?? item(':not(:disabled)'))?.focus()
        }}
        onKeyDown={e => {
          if (e.key === 'Tab') return close()
          const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]:not(:disabled)')]
          const at = items.indexOf(document.activeElement as HTMLElement)
          const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[e.key]
          if (next === undefined) return
          e.preventDefault()
          items.at(next % items.length)?.focus()
        }}
      >
        {[...Map.groupBy(options, ([, , more]) => more?.group ?? '')].map(([group, list]) => {
          const items = list.map(([v, name, { hint, off } = {}]) => (
            <button
              key={v}
              type="button"
              role="menuitemradio"
              aria-checked={v === value}
              disabled={!!off}
              tabIndex={-1}
              onClick={() => {
                onChange(v)
                close()
              }}
            >
              <span className={s.option}>
                {name}
                {(off || hint) && <small>{[off, hint].filter(Boolean).join(' · ')}</small>}
              </span>
              {v === value && <Check />}
            </button>
          ))
          return group ? (
            <fieldset key={group}>
              <legend>{group}</legend>
              {items}
            </fieldset>
          ) : (
            <Fragment key="">{items}</Fragment>
          )
        })}
      </div>
    </span>
  )
}
