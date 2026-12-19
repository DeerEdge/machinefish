import { CATALOG, type Cli, EFFORTS } from '@machinefish/protocol'
import { Menu } from './Menu'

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
        options={[
          ['', 'Default model'],
          ...CATALOG.filter(m => m.cli === cli).map((m): [string, string] => [m.id, m.label]),
        ]}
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
