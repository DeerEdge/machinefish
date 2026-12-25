import {
  type Access,
  CATALOG,
  type Cli,
  EFFORTS,
  findModel,
  type MachineState,
  PROVIDERS,
  unavailable,
} from '@machinefish/protocol'
import { Menu, type Option } from './Menu'
import menu from './Menu.module.css'

const capital = (word: string) => word[0].toUpperCase() + word.slice(1)
const ACCESS: Record<Access, string> = { subscription: 'subscription', api: 'API key', local: 'local' }
const CLIS: Record<Cli, string> = { claude: 'Claude Code', codex: 'Codex' }

/** The catalog by provider and how it's paid for, by name only (what each is best for is for chats picking workers);
 * what `machine` can't run is greyed with why, as is, in a chat on `cli`, any other CLI's model, since its session is
 * that CLI's. */
export function modelOptions(machine?: MachineState, cli?: Cli): Option[] {
  return [
    ['', 'Default model'],
    ...CATALOG.map((m): Option => {
      const off =
        cli && m.cli !== cli ? `Runs on ${CLIS[m.cli]}: start a new chat for it` : machine && unavailable(m, machine)
      return [
        m.id,
        m.label,
        {
          group: `${PROVIDERS[m.provider].label} · ${m.access.map(a => ACCESS[a]).join(' or ')}`,
          off: off ? capital(off) : undefined,
        },
      ]
    }),
  ]
}

type Props = {
  cli?: Cli
  machine?: MachineState
  model?: string
  effort?: string
  fast?: boolean
  onChange: (model?: string, effort?: string, fast?: boolean) => void
}

/** The model and effort pickers: the default (the empty value), then the catalog, and the efforts the model takes,
 * then, for a model that has one, the fast switch. */
export function ModelOptions({ cli, machine, model = '', effort = '', fast = false, onChange }: Props) {
  const effortsOf = (id: string) => findModel(id)?.efforts ?? EFFORTS
  return (
    <>
      <Menu
        label="Model"
        value={findModel(model)?.id ?? ''}
        options={modelOptions(machine, cli)}
        onChange={m =>
          onChange(m || undefined, effortsOf(m).includes(effort) ? effort : undefined, fast && !!findModel(m)?.fast)
        }
      />
      <Menu
        label="Effort"
        value={effort}
        options={[
          ['', 'Default effort'],
          ...effortsOf(model).map((e): Option => [e, `${e === 'xhigh' ? 'Extra high' : capital(e)} effort`]),
        ]}
        onChange={e => onChange(model || undefined, e || undefined, fast)}
      />
      {findModel(model)?.fast && (
        <button
          type="button"
          className={menu.button}
          aria-pressed={fast}
          title="Faster output, costs more (Claude: billed from usage credits)"
          onClick={() => onChange(model, effort || undefined, !fast)}
        >
          Fast
        </button>
      )}
    </>
  )
}
