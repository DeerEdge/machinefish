import type { DirectoryEntry } from '@machinefish/protocol'

const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)

// Reused rows: this runs for every distinct word on every keystroke.
let [older, prev, row] = [new Int32Array(64), new Int32Array(64), new Int32Array(64)]

/** Edit distance from `a` to the closest start of `b`, a swap of neighbors counting as one, or Infinity once it must
 * exceed `max`: "serc" is one edit from "search", as typing goes. */
function distance(a: string, b: string, max: number) {
  if (b.length < a.length - max) return Number.POSITIVE_INFINITY
  if (b.length >= row.length) [older, prev, row] = [older, prev, row].map(() => new Int32Array(b.length + 1))
  for (let j = 0; j <= b.length; j++) prev[j] = j
  for (let i = 1; i <= a.length; i++) {
    row[0] = i
    let least = i
    for (let j = 1; j <= b.length; j++) {
      let d = Math.min(prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1), prev[j] + 1, row[j - 1] + 1)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, older[j - 2] + 1)
      row[j] = d
      if (d < least) least = d
    }
    if (least > max) return Number.POSITIVE_INFINITY
    ;[older, prev, row] = [prev, row, older]
  }
  const least = Math.min(...prev.subarray(0, b.length + 1))
  return least <= max ? least : Number.POSITIVE_INFINITY
}

/** How well `q` appears in `w`, 0 to 1: the whole of it, its start, or inside it. */
const contains = (q: string, w: string) =>
  w === q ? 1 : w.startsWith(q) ? 0.9 : q.length > 2 && w.includes(q) ? 0.6 : 0

/** `contains`, or else lower for a typo or two: an edit per four letters typed. */
function similarity(q: string, w: string) {
  const max = Math.floor(q.length / 4)
  if (!max) return contains(q, w)
  return contains(q, w) || Math.max(0, 0.6 - 0.15 * distance(q, w.slice(0, q.length + max), max))
}

type DirectoryIndex = ReturnType<typeof indexDirectory>

/** Splits every name and description into words once, numbered, so each keystroke only compares the query. */
export function indexDirectory(directory: DirectoryEntry[]) {
  const ids = new Map<string, number>()
  const id = (w: string) => ids.get(w) ?? ids.set(w, ids.size).size - 1
  const plugins = directory.map(entry => {
    const name = words(entry.id.split('@')[0])
    return { entry, joined: name.join(''), name: name.map(id), text: words(entry.description).map(id) }
  })
  return { plugins, vocabulary: [...ids.keys()], seen: new Map<string, Float32Array>() }
}

/** Plugins matching every query word somewhere, or the whole query in the name, ignoring spaces and hyphens. Each
 * word counts double in the name; typos count less than exact words; the most installed win ties. */
export function search({ plugins, vocabulary, seen }: DirectoryIndex, query: string, limit: number) {
  const terms = words(query)
  const whole = terms.join('')
  if (!whole) return []
  // Each distinct word is compared once per term, not once per plugin that uses it, and the terms already typed are
  // remembered: typing extends only the last one.
  const matches = terms.map(q => {
    const scores = seen.get(q) ?? Float32Array.from(vocabulary, w => similarity(q, w))
    seen.set(q, scores)
    return scores
  })
  const best = (scores: Float32Array, ws: number[]) => {
    let top = 0
    for (const w of ws) top = Math.max(top, scores[w])
    return top
  }
  // Query words next to each other in the description count again, so "web search" beats "web" here, "search" there.
  const phrase = (text: number[]) => {
    let bonus = 0
    for (let i = 1; i < matches.length; i++)
      for (let k = 1; k < text.length; k++) {
        const [a, b] = [matches[i - 1][text[k - 1]], matches[i][text[k]]]
        if (a && b) bonus = Math.max(bonus, a + b)
      }
    return bonus
  }
  return plugins
    .flatMap(({ entry, name, joined, text }) => {
      const named = 4 * contains(whole, joined)
      const each = matches.map(scores => Math.max(2 * best(scores, name), best(scores, text)))
      if (!named && each.includes(0)) return []
      return [{ entry, score: named + each.reduce((a, b) => a + b, 0) + phrase(text) }]
    })
    .sort((a, b) => b.score - a.score || (b.entry.installs ?? 0) - (a.entry.installs ?? 0))
    .slice(0, limit)
    .map(r => r.entry)
}
