// The models machinefish can run, and what a machine needs to run each. Facts as of 2026-12, from each vendor's model
// and pricing pages and the CLIs' own catalogs (Claude Code 2.1.353, codex-cli 0.179.0).
import type { Cli, MachineState } from './index.ts'

/** Where a model runs. `key`: the env var holding its API key, which agents report as set or not, never its value;
 * `url`: an OpenAI-compatible endpoint Codex reaches through its Responses API. */
export const PROVIDERS = {
  anthropic: { label: 'Anthropic', key: 'ANTHROPIC_API_KEY' },
  openai: { label: 'OpenAI', key: 'OPENAI_API_KEY' },
  ollama: { label: 'Ollama' },
  lmstudio: { label: 'LM Studio' },
  openrouter: { label: 'OpenRouter', key: 'OPENROUTER_API_KEY', url: 'https://openrouter.ai/api/v1' },
  groq: { label: 'Groq', key: 'GROQ_API_KEY', url: 'https://api.groq.com/openai/v1' },
  together: { label: 'Together AI', key: 'TOGETHER_API_KEY', url: 'https://api.together.ai/v1' },
} satisfies Record<string, { label: string; key?: string; url?: string }>
export type Provider = keyof typeof PROVIDERS

/** How its use is paid for: a CLI's subscription sign-in, an API key, or nothing (a model on the machine itself). */
export type Access = 'subscription' | 'api' | 'local'

/** `context`: tokens its CLI gives it; `price`: USD per million tokens, null where unknown or free; `efforts`: the
 * reasoning efforts it takes, none where its CLI can't set one; `slug`: what its CLI's `--model` takes, when not
 * its id. */
export type Model = {
  id: string
  cli: Cli
  label: string
  provider: Provider
  access: Access[]
  bestFor: string
  modalities: { in: string[]; out: string[] }
  context: number | null
  price: { in: number; out: number } | null
  efforts: string[]
  /** Its CLI can serve it faster for more (Claude: billed from usage credits, even on a subscription). */
  fast?: true
  aliases?: string[]
  slug?: string
}

/** Reasoning efforts every Claude and OpenAI model takes; a model picked from no list (its CLI's default) gets these. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
const ULTRA = [...EFFORTS, 'ultra'] // Codex only: splits the work across its own subagents
const text = { in: ['text'], out: ['text'] }
const image = { in: ['text', 'image'], out: ['text'] }
const paid: Access[] = ['subscription', 'api']

// `alias`: the name Claude Code takes for its newest model of that tier, which an older one gives up.
const claude = (
  id: string,
  alias: string | undefined,
  label: string,
  bestFor: string,
  price: Model['price'],
): Model => ({
  id,
  cli: 'claude',
  label,
  provider: 'anthropic',
  access: paid,
  bestFor,
  modalities: image,
  context: 1_000_000,
  price,
  efforts: EFFORTS,
  aliases: alias ? [alias] : undefined,
})
const gpt = (id: string, bestFor: string, price: Model['price'], efforts = ULTRA, context = 272_000): Model => ({
  id,
  cli: 'codex',
  label: id.replace(/\b[a-z]/g, c => c.toUpperCase()).replace('Gpt', 'GPT'),
  provider: 'openai',
  access: paid,
  bestFor,
  modalities: image,
  context,
  price,
  efforts,
  fast: true,
})
// gpt-oss is what Codex's --oss mode runs and what these hosts serve over the Responses API Codex needs.
const oss = (provider: Provider, slug: string, label: string, access: Access, bestFor: string): Model => ({
  id: provider === 'ollama' ? slug : `${provider}/${slug}`,
  cli: 'codex',
  label,
  provider,
  access: [access],
  bestFor,
  modalities: text,
  context: null,
  price: null,
  efforts: [],
  slug,
})
const UNTESTED = 'Codex through its Responses API is untested there, so try it on something small first.'

/** Newest and most capable first within each provider. */
export const CATALOG: Model[] = [
  claude(
    'claude-opus-5-6',
    'opus',
    'Claude Opus 5.6',
    'Most coding work: multi-step features, refactors and long agentic sessions.',
    { in: 4, out: 20 },
  ),
  {
    ...claude(
      'claude-fable-5-2',
      'fable',
      'Claude Fable 5.2',
      'The hardest, longest work: root-cause hunts and architecture. Twice Opus’s price and slower.',
      { in: 8, out: 40 },
    ),
    fast: true,
  },
  claude(
    'claude-sonnet-5-6',
    'sonnet',
    'Claude Sonnet 5.6',
    'Faster, cheaper everyday coding on well-scoped tasks; good for workers after Opus plans.',
    { in: 2, out: 10 },
  ),
  {
    ...claude(
      'claude-opus-5-5',
      undefined,
      'Claude Opus 5.5',
      'Previous Opus at the same price; the one with fast mode.',
      { in: 4, out: 20 },
    ),
    fast: true,
  },
  claude('claude-sonnet-5-5', undefined, 'Claude Sonnet 5.5', 'Previous Sonnet at the same price.', { in: 2, out: 10 }),
  claude(
    'claude-haiku-5-5',
    'haiku',
    'Claude Haiku 5.5',
    'Fast, very cheap volume work: search, summaries and simple mechanical edits.',
    { in: 0.1, out: 0.5 },
  ),
  {
    ...gpt(
      'gpt-6.3-astra',
      'OpenAI’s strongest, for the hardest end-to-end coding and research. Plus plans get low and medium only.',
      { in: 8, out: 40 },
    ),
    modalities: { in: ['text', 'image', 'audio'], out: ['text'] },
  },
  gpt('gpt-6.2-sol', 'OpenAI’s everyday coding model: a quarter of Astra’s price.', { in: 2, out: 10 }, ULTRA, 500_000),
  gpt(
    'gpt-6.1-terra',
    'Visual work: screenshots, charts and UI, and clear writing. Cheap.',
    { in: 1, out: 5 },
    ULTRA,
    500_000,
  ),
  gpt(
    'gpt-6-luna',
    'OpenAI’s cheapest: summaries, extraction and small, well-specified changes.',
    { in: 0.1, out: 0.5 },
    EFFORTS,
  ),
  gpt('gpt-6.2-astra', 'Previous Astra at the same price; only if 6.3 does worse on a task.', { in: 8, out: 40 }),
  gpt('gpt-6.1-sol', 'Previous Sol; 6.2 Sol is newer at the same price.', { in: 2, out: 10 }, ULTRA, 500_000),
  gpt('gpt-6-astra', 'Older Astra that costs more than 6.3 Astra.', { in: 10, out: 50 }),
  gpt('gpt-6-sol', 'Legacy Sol; prefer 6.2 Sol.', { in: 2, out: 10 }),
  gpt('gpt-5.6-luna', 'Legacy fast model that costs more than 6 Luna.', { in: 0.2, out: 1.2 }, EFFORTS),
  oss(
    'ollama',
    'gpt-oss:20b',
    'gpt-oss 20B',
    'local',
    'Private, offline work: nothing leaves the machine. Weaker than hosted models on long agent tasks.',
  ),
  oss('lmstudio', 'openai/gpt-oss-20b', 'gpt-oss 20B', 'local', 'The same private, offline model, through LM Studio.'),
  oss('openrouter', 'openai/gpt-oss-120b', 'gpt-oss 120B', 'api', `Open-weight model on OpenRouter. ${UNTESTED}`),
  oss('groq', 'openai/gpt-oss-120b', 'gpt-oss 120B', 'api', `Very low-latency open-weight model. ${UNTESTED}`),
  oss('together', 'openai/gpt-oss-120b', 'gpt-oss 120B', 'api', `Hosted open-weight model. ${UNTESTED}`),
]

/** The catalog entry an id or alias names. */
export const findModel = (id?: string) => (id ? CATALOG.find(m => m.id === id || m.aliases?.includes(id)) : undefined)

/** What a machine has to run models with, as its agent last found: the CLIs on its PATH, the providers' API-key env
 * vars that are set (names only), and per local server that answered, the models it has. */
export type Runtimes = { clis: string[]; keys: string[]; local: Partial<Record<Provider, string[]>> }

export const CLI_NAMES: Record<Cli, string> = { claude: 'Claude Code', codex: 'Codex' }

/** Why the machine can't run the model, or undefined when it can. */
export function unavailable(m: Model, { runtimes, accounts }: Pick<MachineState, 'runtimes' | 'accounts'>) {
  if (!runtimes) return // an agent too old to say, left to try
  if (!runtimes.clis.includes(m.cli)) return `${CLI_NAMES[m.cli]} not installed`
  const { label, key } = PROVIDERS[m.provider] as { label: string; key?: string }
  if (m.access.includes('local')) return runtimes.local[m.provider] ? undefined : `${label} not running`
  if (key && runtimes.keys.includes(key)) return
  const method = accounts?.[m.cli]?.method
  if (m.access.includes('subscription'))
    return method && method !== 'none' ? undefined : `${CLI_NAMES[m.cli]} signed out`
  return `no ${key}`
}

/** Why the model (unset: Claude Code's default) can't run in the cloud through the machine, or undefined when it can. */
export function cloudless(m: Model | undefined, machine: Pick<MachineState, 'runtimes' | 'accounts' | 'cloud'>) {
  if (!machine.cloud) return 'the machine needs a newer machinefish'
  if (m?.provider === 'openai') return unavailable(m, machine)
  if (m && m.cli !== 'claude') return 'pick an OpenAI or Claude model'
  if (machine.cloud !== 'both') return 'the machine needs a newer machinefish for Claude cloud'
  if (machine.accounts?.claude?.method !== 'subscription') return 'sign in to Claude Code with claude.ai'
  return unavailable(m ?? CATALOG[0], machine)
}

/** How a model is paid for on a machine: a subscription it's signed in with, else an API key, or nothing. Claude Code
 * bills an API key in its environment ahead of a sign-in. */
export function costBasis(m: Model, { accounts, runtimes }: Pick<MachineState, 'accounts' | 'runtimes'>): Access {
  if (m.access.includes('local')) return 'local'
  const { key } = PROVIDERS[m.provider] as { key?: string }
  if (m.cli === 'claude' && key && runtimes?.keys.includes(key)) return 'api'
  return m.access.includes('subscription') && accounts?.[m.cli]?.method === 'subscription' ? 'subscription' : 'api'
}
