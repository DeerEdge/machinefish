import { MODELS } from '@machinefish/protocol'

/** A model picker's choices: Claude Code's default (the empty value), then its aliases. */
export function ModelOptions() {
  return (
    <>
      <option value="">Default model</option>
      {MODELS.map(m => (
        <option key={m} value={m}>
          {m[0].toUpperCase() + m.slice(1)}
        </option>
      ))}
    </>
  )
}
