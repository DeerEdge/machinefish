import type { ClientMessage, MachineState } from '@fleet/protocol'
import { useEffect, useState } from 'react'

/** Live machines from the hub; reconnects when the hub restarts. */
export function useFleet() {
  const [machines, setMachines] = useState<MachineState[]>([])
  useEffect(() => {
    let ws: WebSocket
    let retry: number
    const connect = () => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/client`)
      ws.onmessage = e => {
        const msg = JSON.parse(e.data) as ClientMessage
        if (msg.t === 'snapshot') setMachines(msg.machines)
        else setMachines(ms => [...ms.filter(m => m.id !== msg.machine.id), msg.machine])
      }
      ws.onclose = () => {
        retry = window.setTimeout(connect, 2000)
      }
    }
    connect()
    return () => {
      clearTimeout(retry)
      ws.onclose = null
      ws.close()
    }
  }, [])
  return machines.toSorted((a, b) => a.id.localeCompare(b.id))
}
