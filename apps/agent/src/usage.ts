import { createReadStream } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import type { Limit, TaskEvent, TokenDay, ToolUsage, Usage } from '@machinefish/protocol'

// Token counts, model names and limits only: transcript content never leaves this file.
const DAYS = 14
const CLAUDE = path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude'), 'projects')
const CODEX = path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'), 'sessions')

type Row = Omit<TokenDay, 'day'> & { at: number; id?: string }
type Reading = Omit<ToolUsage, 'days'>
/** `end`: where its last whole line ends; `model` and `total`: Codex's as of there. */
type Parsed = { end: number; rows: Row[]; limits?: Reading; model?: string; total?: Record<string, number> }

/** The whole lines of a file's first `size` bytes from `from.end` on, counted in `to.end`; one still being written
 * waits for the next read. */
async function* lines(file: string, size: number, from: Parsed, to: Parsed) {
  const input = createReadStream(file, { start: from.end, end: size - 1 })
  for await (const line of createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY })) {
    const end = to.end + Buffer.byteLength(line) + 1
    if (end > size) return
    to.end = end
    yield line
  }
}

async function claudeFile(file: string, size: number, from: Parsed): Promise<Parsed> {
  const rows = [...from.rows]
  const to = { ...from, rows }
  for await (const line of lines(file, size, from, to)) {
    // Only assistant messages carry usage; everything else is skipped unparsed.
    if (!line.includes('"usage"')) continue
    try {
      const { type, timestamp, message: m } = JSON.parse(line)
      const u = m?.usage
      if (type !== 'assistant' || !u || m.model === '<synthetic>') continue
      rows.push({
        id: m.id,
        at: Date.parse(timestamp),
        model: m.model,
        input: u.input_tokens ?? 0,
        output: u.output_tokens ?? 0,
        cacheRead: u.cache_read_input_tokens ?? 0,
        cacheWrite: u.cache_creation_input_tokens ?? 0,
      })
    } catch {} // not JSON
  }
  return to
}

type CodexWindow = { used_percent: number; window_minutes: number; resets_at?: number; resets_in_seconds?: number }
const codexLimit = (w: CodexWindow, at: number): Limit => ({
  window: w.window_minutes % 1440 ? `${w.window_minutes / 60}h` : `${w.window_minutes / 1440}d`,
  usedPercent: w.used_percent,
  // Older Codex versions give seconds from the event instead of a time.
  resetsAt: w.resets_at
    ? w.resets_at * 1000
    : w.resets_in_seconds !== undefined
      ? at + w.resets_in_seconds * 1000
      : undefined,
})

async function codexFile(file: string, size: number, from: Parsed): Promise<Parsed> {
  const rows = [...from.rows]
  const to: Parsed = { ...from, rows }
  for await (const line of lines(file, size, from, to)) {
    if (!line.includes('"turn_context"') && !line.includes('"token_count"')) continue
    try {
      const { type, timestamp, payload: p } = JSON.parse(line)
      if (type === 'turn_context') to.model = p.model ?? to.model
      if (p?.type !== 'token_count') continue
      const at = Date.parse(timestamp)
      const rl = p.rate_limits
      if (rl)
        to.limits = {
          plan: rl.plan_type ?? undefined,
          limitsAt: at,
          limits: [rl.primary, rl.secondary].filter(Boolean).map(w => codexLimit(w, at)),
        }
      const total = p.info?.total_token_usage
      if (!total) continue
      // Codex repeats token_count when only the limits change, so count the growth of the running total.
      const grew = (k: string) => (total[k] ?? 0) - (to.total?.[k] ?? 0)
      // Codex's input includes the cached part.
      const cacheRead = grew('cached_input_tokens')
      rows.push({
        at,
        model: to.model ?? 'unknown',
        input: grew('input_tokens') - cacheRead,
        output: grew('output_tokens'),
        cacheRead,
        cacheWrite: 0,
      })
      to.total = total
    } catch {}
  }
  return to
}

// Transcripts are large and only grow, so one that grew is read on from where the last read ended.
const cache = new Map<string, { size: number; mtimeMs: number; parsed: Parsed }>()

/** Parsed files under `dir` changed since `cutoff`; older ones can't hold rows we'd show. */
async function scan(
  dir: string,
  match: (name: string) => boolean,
  parse: (file: string, size: number, from: Parsed) => Promise<Parsed>,
  cutoff: number,
) {
  const out: Parsed[] = []
  for (const f of await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])) {
    if (!f.isFile() || !match(f.name)) continue
    const file = path.join(f.parentPath, f.name)
    const st = await stat(file).catch(() => undefined)
    if (!st || st.mtimeMs < cutoff) {
      cache.delete(file)
      continue
    }
    let hit = cache.get(file)
    if (hit?.size !== st.size || hit.mtimeMs !== st.mtimeMs) {
      const from = hit && st.size > hit.size ? hit.parsed : { end: 0, rows: [] }
      hit = { size: st.size, mtimeMs: st.mtimeMs, parsed: await parse(file, st.size, from) }
      cache.set(file, hit)
    }
    out.push(hit.parsed)
  }
  return out
}

/** Rows summed per local day and model; Claude writes a message once per content block, so ids count once. */
function days(parsed: Parsed[], cutoff: number) {
  const seen = new Set<string>()
  const out = new Map<string, TokenDay>()
  for (const r of parsed.flatMap(p => p.rows)) {
    if (!(r.at >= cutoff) || (r.id && seen.has(r.id))) continue
    if (r.id) seen.add(r.id)
    const day = new Date(r.at).toLocaleDateString('sv') // YYYY-MM-DD, local time
    const d = out.get(`${day} ${r.model}`) ?? { day, model: r.model, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    d.input += r.input
    d.output += r.output
    d.cacheRead += r.cacheRead
    d.cacheWrite += r.cacheWrite
    out.set(`${day} ${r.model}`, d)
  }
  return [...out.values()].filter(d => d.input + d.output + d.cacheRead + d.cacheWrite)
}

// Claude Code keeps its plan limits nowhere on disk, so the agent remembers the latest it told: in the stream of a run
// the agent started, or asked for its /usage.
let claudeLimits: Reading = {}
/** A reading may tell of only some of the windows; the rest stay as last told. */
function toldLimits(limits: Limit[]) {
  if (!limits.length) return
  const others = claudeLimits.limits?.filter(o => !limits.some(l => l.window === o.window)) ?? []
  claudeLimits = {
    limits: [...others, ...limits].sort((a, b) => a.window.localeCompare(b.window)),
    limitsAt: Date.now(),
  }
}
/** Takes the limits in what /usage says, if any:
 * `Current week (all models): 97% used · resets Dec 31 at 1:30am (Asia/Calcutta)`. */
export function claudeUsage(text: string) {
  const limits: Limit[] = []
  for (const [, name, used, resets = ''] of text.matchAll(
    /^\s*Current (session|week \(all models\)): (\d+)% used(?:.*resets (.+?) \()?/gm,
  )) {
    const [, date, h, m = '00', half] = /^(?:(\w+ \d+) at )?(\d+)(?::(\d+))?([ap]m)$/.exec(resets) ?? []
    const now = new Date()
    const at = new Date(`${date ? `${date} ${now.getFullYear()}` : now.toDateString()} ${h}:${m} ${half}`)
    // It names no year, nor a day when that's today or the coming night.
    if (at.getTime() < now.getTime() - 86_400_000) at.setFullYear(at.getFullYear() + 1)
    else if (!date && at < now) at.setDate(at.getDate() + 1)
    limits.push({ window: name === 'session' ? '5h' : '7d', usedPercent: +used, resetsAt: at.getTime() || undefined })
  }
  toldLimits(limits)
}
type ClaudeWindow = { utilization?: number; resetsAt?: number }
export function claudeRateLimit(event: TaskEvent) {
  const info = (event.rate_limit_info ?? {}) as ClaudeWindow & { rateLimitType?: string; unifiedWindows?: object }
  const windows = Object.entries(info.unifiedWindows ?? { [info.rateLimitType ?? 'limit']: info }) as [
    string,
    ClaudeWindow,
  ][]
  const limits = windows
    .filter(([, w]) => typeof w.utilization === 'number')
    .map(([name, w]) => ({
      window: name.replace('five_hour', '5h').replace('seven_day', '7d').replaceAll('_', ' '),
      // A fraction, unlike Codex's percent.
      usedPercent: Math.round((w.utilization ?? 0) * 100),
      resetsAt: w.resetsAt && w.resetsAt * 1000,
    }))
  toldLimits(limits)
}

export async function readUsage(): Promise<Usage> {
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  const cutoff = start.setDate(start.getDate() - (DAYS - 1))
  const claude = await scan(CLAUDE, n => n.endsWith('.jsonl'), claudeFile, cutoff)
  const codex = await scan(CODEX, n => n.startsWith('rollout-') && n.endsWith('.jsonl'), codexFile, cutoff)
  const latest = codex.flatMap(p => p.limits ?? []).sort((a, b) => (b.limitsAt ?? 0) - (a.limitsAt ?? 0))[0]
  return { claude: { ...claudeLimits, days: days(claude, cutoff) }, codex: { ...latest, days: days(codex, cutoff) } }
}
