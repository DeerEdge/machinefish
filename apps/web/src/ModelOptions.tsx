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

const capital = (word: string) => word[0].toUpperCase() + word.slice(1)
const ACCESS: Record<Access, string> = { subscription: 'subscription', api: 'API key', local: 'local' }
const CLIS: Record<Cli, string> = { claude: 'Claude Code', codex: 'Codex' }

/** The catalog by provider and how it's paid for, each with what it's best for and takes in; what `machine` can't run
 * is greyed with why, as is, in a chat on `cli`, any other CLI's model, since its session is that CLI's. */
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
          hint: `${m.bestFor} Takes ${m.modalities.in.join(', ')}.`,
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
  onChange: (model?: string, effort?: string) => void
}

/** The model and effort pickers: the default (the empty value), then the catalog, and the efforts the model takes. */
export function ModelOptions({ cli, machine, model = '', effort = '', onChange }: Props) {
  const effortsOf = (id: string) => findModel(id)?.efforts ?? EFFORTS
  return (
    <>
      <Menu
        label="Model"
        value={findModel(model)?.id ?? ''}
        options={modelOptions(machine, cli)}
        onChange={m => onChange(m || undefined, effortsOf(m).includes(effort) ? effort : undefined)}
      />
      <Menu
        label="Effort"
        value={effort}
        options={[
          ['', 'Default effort'],
          ...effortsOf(model).map((e): Option => [e, `${e === 'xhigh' ? 'Extra high' : capital(e)} effort`]),
        ]}
        onChange={e => onChange(model || undefined, e || undefined)}
      />
    </>
  )
}
