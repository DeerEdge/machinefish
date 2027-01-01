import type { GitCommit } from '@machinefish/protocol'

/** The columns drawn: further lanes share the last one, so hundreds of branches leave the text its room. */
export const MAX_LANES = 8

/** What a row stands for: a commit, or a worktree (`dotted`) on the commit it's at. */
export type Node = Pick<GitCommit, 'sha' | 'parents'> & { dotted?: true }
/** A line in column `at`. */
export type Lane = { at: number; dotted?: true }
/** A node's column, and the lines in its row: those passing by, those that end in it from above, and those that leave
 * it below. */
export type Row = { at: number; through: Lane[]; into: Lane[]; out: Lane[] }

/** Lays the nodes out, each above its parents. A line keeps its column from the child's row to the parent's, and bends
 * only into and out of their nodes. The first column is `main`'s alone. */
export function lanesOf(nodes: Node[], main: Set<string>, max = MAX_LANES): Row[] {
  const lanes: (Lane & { to: string })[] = []
  const free = () => {
    let at = 1
    while (lanes[at]) at++
    return at
  }
  const drawn = (list: Lane[]) => {
    const row: Lane[] = []
    for (const l of list)
      if (l && l.at < max - 1) row.push(l)
      else if (l && row.at(-1)?.at !== max - 1) row.push({ at: max - 1, dotted: l.dotted })
    return row
  }
  return nodes.map(({ sha, parents, dotted }) => {
    const into = lanes.filter(l => l?.to === sha)
    const at = main.has(sha) ? 0 : (into[0]?.at ?? free())
    for (const l of into) delete lanes[l.at]
    const through = drawn(lanes)
    const out = [...new Set(parents)].map((to, i) => {
      // A merge joins a line already on its way to what it merged.
      const joined = i ? lanes.find(l => l?.to === to) : undefined
      if (joined) return joined
      const lane = { at: i ? free() : at, to, dotted }
      lanes[lane.at] = lane
      return lane
    })
    return { at: Math.min(at, max - 1), through, into: drawn(into), out: drawn(out.sort((a, b) => a.at - b.at)) }
  })
}

type Commits = Map<string, GitCommit>

/** The loaded commits that `tips` contain. */
export function reachable(tips: string[], commits: Commits) {
  const seen = new Set<string>()
  const next = [...tips]
  for (let sha = next.pop(); sha; sha = next.pop()) {
    const commit = commits.get(sha)
    if (!commit || seen.has(sha)) continue
    seen.add(sha)
    next.push(...commit.parents)
  }
  return seen
}

/** The chat whose branch a merge's subject says it took, as git words it. */
export const mergedIn = (subject: string) => /^Merge branch 'machinefish\/([^']+)'/.exec(subject)?.[1]

/** Whose line each commit is on: the first to claim it by its tip, following first parents; '' is nobody's. An agent's
 * branch is gone once merged, but git's own subject for the merge still names it. */
export function linesOf(tips: [sha: string, whose: string][], commits: Commits) {
  const lines = new Map<string, string>()
  const claim = (tip: string, whose: string) => {
    for (let c = commits.get(tip); c && !lines.has(c.sha); c = commits.get(c.parents[0])) lines.set(c.sha, whose)
  }
  for (const [sha, whose] of tips) claim(sha, whose)
  for (const { parents, subject } of commits.values()) {
    const merged = parents[1] && mergedIn(subject)
    if (merged) claim(parents[1], merged)
  }
  return lines
}
