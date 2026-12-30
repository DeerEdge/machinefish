import {
  ArrowUpDown,
  Bell,
  Bot,
  ChevronDown,
  ChevronUp,
  CircleCheck,
  Clock,
  Cpu,
  DollarSign,
  GripVertical,
  KeyRound,
  ListEnd,
  type LucideIcon,
  MemoryStick,
  Monitor,
  SlidersHorizontal,
} from 'lucide-react'
import { memo, useCallback, useEffect, useId, useState } from 'react'
import m from './Menu.module.css'
import s from './UsageBar.module.css'

export type View = 'Usage' | 'Tasks' | 'Machines'
/** `label`: what the bar calls it; `tool`: the plan it's about, whose logo it shows; `view`: the one it opens. */
type Widget = {
  name: string
  label: string
  tool?: 'claude' | 'codex'
  icon?: LucideIcon
  view?: View
}
const plan = (tool: 'claude' | 'codex', name: string, label: string): Widget => ({ name, label, tool, view: 'Usage' })
export const WIDGETS = {
  'claude-5h': plan('claude', 'Claude 5 hours', '5 hours'),
  'claude-7d': plan('claude', 'Claude week', 'Week'),
  'claude-reset': plan('claude', 'Claude next reset', 'Resets in'),
  'codex-5h': plan('codex', 'Codex 5 hours', '5 hours'),
  'codex-7d': plan('codex', 'Codex week', 'Week'),
  'codex-reset': plan('codex', 'Codex next reset', 'Resets in'),
  agents: { name: 'Agents running', label: 'Running', icon: Bot, view: 'Tasks' },
  requests: { name: 'Chats waiting for you', label: 'Waiting for you', icon: Bell, view: 'Tasks' },
  queued: { name: 'Queued messages', label: 'Queued', icon: ListEnd, view: 'Tasks' },
  finished: { name: 'Finished today', label: 'Finished today', icon: CircleCheck, view: 'Tasks' },
  machines: { name: 'Machines online', label: 'Machines', icon: Monitor, view: 'Machines' },
  cpu: { name: "This computer's CPU", label: 'CPU', icon: Cpu, view: 'Machines' },
  memory: { name: "This computer's memory", label: 'Memory', icon: MemoryStick, view: 'Machines' },
  network: { name: "This computer's network", label: '', icon: ArrowUpDown, view: 'Machines' },
  spent: { name: 'API keys this month', label: 'API keys', icon: KeyRound, view: 'Usage' },
  cost: { name: 'Cost of all chats', label: 'Chats', icon: DollarSign, view: 'Tasks' },
  clock: { name: 'Clock', label: '', icon: Clock },
} satisfies Record<string, Widget>
export type WidgetId = keyof typeof WIDGETS
export const widget = (id: WidgetId): Widget => WIDGETS[id]
const ids = Object.keys(WIDGETS) as WidgetId[]

const BACKGROUNDS = { sea: 'Sea', off: 'Off', color: 'Color' }
type Background = keyof typeof BACKGROUNDS
const backgrounds = Object.keys(BACKGROUNDS) as Background[]

/** `color`: the one picked for the Color background, as #rrggbb. */
type Choice = { shown: WidgetId[]; sea: Background; color: string }
const DEFAULT: Choice = {
  shown: ['claude-5h', 'claude-7d', 'codex-5h', 'codex-7d', 'agents'],
  sea: 'sea',
  color: '#3d2466',
}

/** What was picked, less anything this version doesn't know. */
function load(): Choice {
  try {
    const saved = JSON.parse(localStorage.getItem('widgets') ?? 'null')
    if (!saved) return DEFAULT
    return {
      shown: Array.isArray(saved.shown)
        ? [...new Set<WidgetId>(saved.shown)].filter(id => ids.includes(id))
        : DEFAULT.shown,
      sea: backgrounds.find(v => v === saved.sea) ?? DEFAULT.sea,
      color: /^#[\da-f]{6}$/i.test(saved.color) ? saved.color : DEFAULT.color,
    }
  } catch {
    return DEFAULT
  }
}

/** 1 where light text reads better over the color, 0 where dark does. */
function ink(color: string) {
  const [r, g, b] = [1, 3, 5].map(i => (Number.parseInt(color.slice(i, i + 2), 16) / 255) ** 2.2)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.18 ? 1 : 0
}

export function useWidgets() {
  const [choice, setChoice] = useState(load)
  useEffect(() => {
    // Whoever never customized gets a later version's defaults.
    if (choice === DEFAULT) localStorage.removeItem('widgets')
    else localStorage.setItem('widgets', JSON.stringify(choice))
  }, [choice])
  const { color } = choice
  useEffect(() => {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(`:root { --bar-color: ${color}; --bar-ink: ${ink(color)} }`)
    document.adoptedStyleSheets.push(sheet)
    return () => {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== sheet)
    }
  }, [color])
  const change = useCallback((next?: Partial<Choice>) => setChoice(old => (next ? { ...old, ...next } : DEFAULT)), [])
  return [choice, change] as const
}

type Props = Choice & {
  /** The shown ones that have nothing to show, comma-separated, as this renders only when a prop changes. */
  missing: string
  onChange: (next?: Partial<Choice>) => void
}

/** Picks and orders the bar's widgets, in a popover above its button. */
export const Customize = memo(({ shown, sea, color, missing, onChange }: Props) => {
  const id = useId()
  const [dragged, setDragged] = useState<WidgetId>()
  const move = (from: WidgetId, to: number) => {
    if (to < 0 || to >= shown.length) return
    onChange({ shown: shown.filter(w => w !== from).toSpliced(to, 0, from) })
  }
  return (
    <span className={`${m.anchor} ${s.customize}`}>
      <button type="button" popoverTarget={id} aria-label="Customize widgets" title="Customize widgets">
        <SlidersHorizontal />
        <span>Customize widgets</span>
      </button>
      <div
        id={id}
        popover="auto"
        role="dialog"
        aria-label="Customize widgets"
        className={`${m.menu} ${s.popover}`}
        onToggle={e => e.newState === 'open' && e.currentTarget.querySelector('input')?.focus()}
      >
        <ul>
          {[...shown, ...ids.filter(w => !shown.includes(w))].map(w => {
            const { name } = WIDGETS[w]
            const at = shown.indexOf(w)
            const on = at >= 0
            return (
              <li
                key={w}
                draggable={on}
                data-dragged={dragged === w || undefined}
                onDragStart={e => {
                  e.dataTransfer.setData('machinefish/widget', w)
                  e.dataTransfer.effectAllowed = 'move'
                  setDragged(w)
                }}
                onDragEnd={() => setDragged(undefined)}
                onDragOver={e => {
                  if (!dragged || !on) return
                  e.preventDefault()
                  if (dragged !== w) move(dragged, at)
                }}
                onDrop={e => e.preventDefault()}
              >
                <GripVertical />
                <label>
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => onChange({ shown: on ? shown.filter(v => v !== w) : [...shown, w] })}
                  />
                  {name}
                  {missing.split(',').includes(w) && <small>no data yet</small>}
                </label>
                {on && (
                  <>
                    {/* Not `disabled` at the ends, which would drop the focus of whoever moves one all the way. */}
                    <button
                      type="button"
                      aria-label={`Move ${name} up`}
                      aria-disabled={!at}
                      onClick={() => move(w, at - 1)}
                    >
                      <ChevronUp />
                    </button>
                    <button
                      type="button"
                      aria-label={`Move ${name} down`}
                      aria-disabled={at === shown.length - 1}
                      onClick={() => move(w, at + 1)}
                    >
                      <ChevronDown />
                    </button>
                  </>
                )}
              </li>
            )
          })}
        </ul>
        <footer>
          <fieldset>
            <legend>Background</legend>
            {backgrounds.map(v => (
              <label key={v}>
                <input type="radio" name={id} checked={v === sea} onChange={() => onChange({ sea: v })} />
                {BACKGROUNDS[v]}
              </label>
            ))}
            <input
              type="color"
              aria-label="Background color"
              value={color}
              onChange={e => onChange({ sea: 'color', color: e.target.value })}
            />
          </fieldset>
          <button type="button" onClick={() => onChange()}>
            Reset
          </button>
        </footer>
      </div>
    </span>
  )
})
