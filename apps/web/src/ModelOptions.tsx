import { type Cli, EFFORTS, MODELS } from '@machinefish/protocol'
import { Menu } from './Menu'

// Named as each CLI's own picker names them: fable → Claude Fable, gpt-6.3-astra → GPT-6.3-Astra.
const modelName = (m: string) =>
  m.startsWith('gpt-') ? m.replace(/\b[a-z]/g, c => c.toUpperCase()).replace('Gpt', 'GPT') : `Claude ${capital(m)}`
const capital = (word: string) => word[0].toUpperCase() + word.slice(1)

const EFFORT_NAMES: [string, string][] = [
  ['', 'Default effort'],
  ...EFFORTS.map((e): [string, string] => [e, `${e === 'xhigh' ? 'Extra high' : capital(e)} effort`]),
]

type Props = { cli?: Cli; model?: string; effort?: string; onChange: (model?: string, effort?: string) => void }

/** The model and effort pickers: the CLI's default (the empty value), then what it accepts. */
export function ModelOptions({ cli = 'claude', model = '', effort = '', onChange }: Props) {
  return (
    <>
      <Menu
        label="Model"
        value={model}
        options={[['', 'Default model'], ...MODELS[cli].map((m): [string, string] => [m, modelName(m)])]}
        onChange={m => onChange(m || undefined, effort || undefined)}
      />
      <Menu
        label="Effort"
        value={effort}
        options={EFFORT_NAMES}
        onChange={e => onChange(model || undefined, e || undefined)}
      />
    </>
  )
}
