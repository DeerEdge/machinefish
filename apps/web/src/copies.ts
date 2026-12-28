import type { MachineState } from '@machinefish/protocol'
import type { Network } from './useMachinefish'

/** A machine as a hub sees it: `n`, the joined hub, unless it's this one. */
export type Copy = { m: MachineState; n?: Network }

/** Each machine once, with every hub's view of it, this hub's first: by the computer whose it is and its id, as two
 * computers' machines may have one name, and a hub renames a machine shared with it that has its own one's. `self`:
 * this hub's own key. */
export function copiesOf(machines: MachineState[], networks: Network[], self = '') {
  // A machine whose computer was renamed leaves its old name behind, offline.
  const latest = (list: MachineState[]) => list.toSorted((a, b) => Number(b.online) - Number(a.online))
  const list = [
    ...latest(machines).map((m): Copy => ({ m })),
    ...networks.flatMap(n => latest(n.machines).map((m): Copy => ({ m, n }))),
  ]
  // A machine is only ever another computer's as this hub can tell, so a joined hub's ids reach no third computer's
  // machines: a joined hub's own are its, and so is the agent it shares here, which this hub saw come over its link.
  // One it says another computer shared with it is that computer's if this hub has that machine's id from it, directly
  // or from its own hub, and this computer shares with the hub saying so; else it stays with that hub. An agent too
  // old to have an id goes by its name.
  const direct = ({ m, n }: Copy) => (!n ? (m.peer ?? self) : !m.peer ? n.key : undefined)
  const owners = new Map(list.flatMap(c => (c.m.uid && direct(c) ? [[c.m.uid, direct(c)] as const] : [])))
  const owner = (c: Copy) =>
    direct(c) ?? ((c.n?.permission !== 'read' && c.m.uid && owners.get(c.m.uid)) || `shared-${c.n?.key}`)
  return { list, owner, copies: Map.groupBy(list, c => `${owner(c)}/${c.m.uid ?? c.m.id}`) }
}

/** The name its computer's own hub gives it. */
export const nameOf = (group: Copy[]) => (group.find(c => !c.m.peer) ?? group[0]).m.id
