import { Check, ChevronDown } from 'lucide-react'
import { Fragment, type ReactNode, useId, useRef, useState } from 'react'
import s from './Menu.module.css'

/** `group`: the heading it's listed under, with the other options that share it; `off`: why it can't be picked ('' where
 * `title` says so); `hint`: a word on what it does; `rule`: a line above it. */
type More = {
  group?: string
  off?: string
  title?: string
  icon?: ReactNode
  hint?: string
  danger?: boolean
  rule?: boolean
}
export type Option = [value: string, name: string, more?: More]

/** `trigger`: what its button shows instead of the chosen option, its options then being actions, not choices, and
 * `className` that button's. */
type Props = {
  label: string
  value: string
  options: Option[]
  onChange: (value: string) => void
  trigger?: ReactNode
  className?: string
}

/** A button showing the chosen option; its menu opens above it (below when there's no room), so it stays in the window
 * from a composer at the bottom. A popover gives Escape, click-outside and focus return. */
export function Menu({ label, value, options, onChange, trigger, className = s.button }: Props) {
  const id = useId()
  const menu = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const close = () => menu.current?.hidePopover()
  return (
    <span className={s.anchor}>
      <button
        type="button"
        className={className}
        popoverTarget={id}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={trigger ? label : undefined}
        title={label}
      >
        {trigger ?? (
          <>
            {(options.find(([v]) => v === value) ?? options[0])[1]}
            <ChevronDown />
          </>
        )}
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
          const item = (state: string) => menu.current?.querySelector<HTMLElement>(`[role^="menuitem"]${state}`)
          if (e.newState === 'open') (item('[aria-checked="true"]:not(:disabled)') ?? item(':not(:disabled)'))?.focus()
        }}
        onKeyDown={e => {
          if (e.key === 'Tab') return close()
          const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)')]
          const at = items.indexOf(document.activeElement as HTMLElement)
          const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[e.key]
          if (next === undefined) return
          e.preventDefault()
          items.at(next % items.length)?.focus()
        }}
      >
        {[...Map.groupBy(options, ([, , more]) => more?.group ?? '')].map(([group, list]) => {
          const items = list.map(([v, name, { off, title, icon, hint, danger, rule } = {}]) => (
            <button
              key={v}
              type="button"
              {...(trigger ? { role: 'menuitem' } : { role: 'menuitemradio', 'aria-checked': v === value })}
              disabled={off !== undefined}
              title={title}
              className={[danger && s.danger, rule && s.rule].filter(Boolean).join(' ') || undefined}
              tabIndex={-1}
              onClick={() => {
                onChange(v)
                close()
              }}
            >
              {icon}
              <span className={s.option}>
                {name}
                {off && <small>{off}</small>}
              </span>
              {hint && <span className={s.hint}>{hint}</span>}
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
