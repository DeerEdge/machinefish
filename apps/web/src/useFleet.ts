import type { MachineState } from '@fleet/protocol'
import { useEffect, useState } from 'react'
import { hub } from './hub'

/** Live machines from the hub. */
export function useFleet() {
  const [machines, setMachines] = useState<MachineState[]>([])
  useEffect(
    () =>
      hub.on(msg => {
        if (msg.t === 'snapshot') setMachines(msg.machines)
        else if (msg.t === 'machine') setMachines(ms => [...ms.filter(m => m.id !== msg.machine.id), msg.machine])
      }),
    [],
  )
  return machines.toSorted((a, b) => a.id.localeCompare(b.id))
}
