import { chmod, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

// Claude's cloud trigger: a scheduled task's API trigger on the user's claude.ai account, each fire of which starts a
// cloud session. Its token stays in this file and in the requests here: never sent to a browser or agent, nor logged.
const API = 'https://api.anthropic.com'
const FIRE_URL = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_\w+\/fire$/
const TOKEN = /^sk-ant-oat[\w-]+$/
const SESSION_URL = /^https:\/\/claude\.ai\/code\/[\w-]+$/
const MAX_TEXT = 65_536

type Trigger = { url: string; token: string }
const valid = (t?: Partial<Trigger>): t is Trigger =>
  typeof t?.url === 'string' && FIRE_URL.test(t.url) && typeof t.token === 'string' && TOKEN.test(t.token)

export async function openTrigger(data: string) {
  const file = path.join(data, 'claude-trigger.json')
  const saved = await readFile(file, 'utf8')
    .then(JSON.parse)
    .catch(() => undefined)
  let trigger: Trigger | undefined = valid(saved) ? saved : undefined
  // Until when Claude asked for no more fires.
  let blocked = 0
  const limited = () =>
    new Error(
      `Claude's hourly limit on cloud starts is reached: try again ${
        blocked > Date.now()
          ? `after ${new Date(blocked).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
          : 'later'
      }.`,
    )
  return {
    isSet: () => !!trigger,
    /** Keeps a new trigger, or a new token for the one kept; with neither value removes it. */
    async save(url?: unknown, token?: unknown) {
      const next = { url: String(url ?? trigger?.url ?? '').trim(), token: String(token ?? '').trim() }
      if (!url && !token) {
        await rm(file, { force: true })
        trigger = undefined
        return
      }
      if (!FIRE_URL.test(next.url)) throw new Error(`The Fire URL must be ${API}/v1/claude_code/routines/trig_…/fire`)
      if (!valid(next)) throw new Error('The token must be the one generated with the trigger (sk-ant-oat…)')
      await writeFile(`${file}.tmp`, JSON.stringify(next), { mode: 0o600 })
      // The mode only applies to a new file, and a crash can leave the .tmp behind.
      await chmod(`${file}.tmp`, 0o600)
      await rename(`${file}.tmp`, file)
      trigger = next
      blocked = 0
    },
    /** Starts a session on `text`; resolves to its URL. Never retried, as each fire that gets through starts one. */
    async fire(text: string) {
      if (!trigger) throw new Error('Claude cloud has no trigger: add one in Settings › Cloud.')
      if (text.length > MAX_TEXT)
        throw new Error(`Too long for Claude cloud: ${text.length} characters with its instructions, of ${MAX_TEXT}.`)
      if (blocked > Date.now()) throw limited()
      // Only tests set MACHINEFISH_TEST_API.
      const res = await fetch(trigger.url.replace(API, process.env.MACHINEFISH_TEST_API ?? API), {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(60_000),
        headers: {
          authorization: `Bearer ${trigger.token}`,
          'anthropic-version': '2023-06-01',
          'anthropic-beta': 'experimental-cc-routine-2026-04-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ text }),
      }).catch(() => {
        throw new Error("Claude's trigger didn't answer. Check claude.ai/code for a new session before sending again.")
      })
      // Only its status is told of a failure: agents and chats see the error, and the body may echo the token.
      if (res.ok) {
        const url = (await res.json().catch(() => undefined))?.claude_code_session_url
        return typeof url === 'string' && SESSION_URL.test(url) ? url : undefined
      }
      if (res.status === 400)
        throw new Error("Claude refused the trigger's request: check that its scheduled task isn't paused.")
      if (res.status === 401)
        throw new Error("Claude refused the trigger's token: generate a new one and save it in Settings › Cloud.")
      if (res.status === 403)
        throw new Error("This Claude account can't use API triggers: check that Claude Code on the web is on for it.")
      if (res.status === 404)
        throw new Error("The trigger's scheduled task is gone: create one and save its trigger in Settings › Cloud.")
      if (res.status === 429) {
        const after = res.headers.get('retry-after') ?? ''
        blocked = (/^\d+$/.test(after) ? Date.now() + Number(after) * 1000 : Date.parse(after)) || 0
        throw limited()
      }
      throw new Error(
        `Claude's trigger failed (HTTP ${res.status}). Check claude.ai/code for a new session before sending again.`,
      )
    },
  }
}
