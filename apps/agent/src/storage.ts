// What the Storage tab and the storage tool show of this computer's disk: what machinefish keeps and every worktree, and
// removing those.
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat, readdir, readFile, readlink, realpath, rm, stat, statfs } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Refused, Storage, StorageAct, Worktree } from '@machinefish/protocol'

/** What it needs of the agent. */
type Host = {
  /** The folder of the chats' worktrees, each named by its chat's id. */
  worktrees: string
  /** Where this agent's hub keeps its chats, if it runs on this computer. */
  data: string
  /** The checkouts of the repositories this agent knows. */
  repos: () => Promise<string[]>
  /** Whether a run uses the chat's worktree, or is about to. */
  running: (id: string) => boolean
  /** Whether the commits at `head`, chat `id`'s if given, are all merged into its repository's main branches. */
  merged: (repo: string, head: string, id?: string) => Promise<boolean>
  /** The id of the hub this agent is connected to, as `hubFile` keeps that of the one a worktree was made for. */
  hub: () => string | undefined
  shown: (path: string) => string
  /** Runs `work` on the chat's worktree once the closings and removals before it are done; a follow-up waits for it. */
  inTurn: <T>(id: string, work: () => Promise<T>) => Promise<T>
  /** Once those closings and removals are. */
  settled: () => Promise<unknown>
}
/** A worktree as found on disk. Without a `repo`, git can't read it or it's `held`. */
type Found = Pick<Worktree, 'id' | 'branch' | 'held' | 'broken'> & {
  dir: string
  repo?: string
  gitDir?: string
  head?: string
  /** The hub it was made for, if it says. */
  hub?: string
  config?: Map<string, string>
}

// The hub's ids name folders and branches here, so only its own shape passes.
export const TASK_ID = /^[0-9a-f]{8}$/
// What a build or install makes again; only where git ignores it, so nothing committed or worth committing goes.
const REBUILT = new Set(
  'node_modules dist build out target release coverage .next .nuxt .turbo .vite .cache __pycache__'.split(' '),
)
// Other files git ignores that nobody would miss.
const LITTER = /(^|\/)(\.DS_Store|\.eslintcache|[^/]*\.(log|tsbuildinfo|pyc))$/
// What's in ~/.machinefish besides the worktrees; the rest is settings.
const NAMES: [RegExp, string][] = [
  [/^tasks$/, 'Chat history'],
  [/^images$/, 'Files sent in chats'],
  [/^chats$/, 'General chats'],
  [/^terminals/, 'Terminal output'],
  [/^(outbox|runs|.*\.log)$/, 'Logs and unsent messages'],
  [/^bin$/, 'Installed tools'],
  [/^(hub-\d+|shared)$/, 'Other hubs'],
]

/** Runs a command below everything else, without the locks a mere look would take from an agent's own git. */
const quiet = async (cmd: string, args: string[], cwd?: string) =>
  (
    await promisify(execFile)('nice', ['-n', '15', cmd, ...args], {
      cwd,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
      maxBuffer: 64 << 20,
    })
  ).stdout
const why = (e: unknown) =>
  String((e as { stderr?: string }).stderr || (e as Error).message || e)
    .trim()
    .replace(/^fatal: /, '')
const inside = (dir: string, of: string) => dir.startsWith(of + path.sep)

/** Where git keeps what it knows of a worktree, or '' once that's gone. */
async function gitDirOf(dir: string) {
  const link = /^gitdir: (.*)$/m.exec(await readFile(path.join(dir, '.git'), 'utf8').catch(() => ''))?.[1]
  return link ? realpath(path.resolve(dir, link)).catch(() => '') : ''
}

/** `work` on each of `list`, three at a time: git reads many files. */
async function each<T, R>(list: T[], work: (item: T) => Promise<R>) {
  const done: R[] = []
  const left = [...list.entries()]
  const next = async () => {
    for (let at = left.shift(); at; at = left.shift()) done[at[0]] = await work(at[1])
  }
  await Promise.all([next(), next(), next()])
  return done
}

/** The space each of `wanted` takes on disk, in bytes, by one `du` over `roots`, which they're in. It follows no links
 * and stays on the disk; a file with several hard links counts once, for the first folder it's met in. */
async function sizesOf(roots: string[], wanted: string[]) {
  const sizes = new Map(wanted.map(dir => [dir, 0]))
  if (!roots.length) return sizes
  // Every folder gets a line: far too many to keep, so each is looked at as it comes.
  const du = spawn('nice', ['-n', '15', 'du', '-kPx', ...roots], { stdio: ['ignore', 'pipe', 'ignore'] })
  const ended = new Promise((resolve, reject) => du.on('error', reject).on('close', resolve))
  let rest = ''
  for await (const part of du.stdout.setEncoding('utf8')) {
    const lines = (rest + part).split('\n')
    rest = lines.pop() ?? ''
    for (const line of lines) {
      const tab = line.indexOf('\t')
      const dir = line.slice(tab + 1)
      const known = sizes.get(dir)
      // One inside another root may come again, as nothing where du skips what it has counted.
      if (known !== undefined) sizes.set(dir, Math.max(known, Number(line.slice(0, tab)) * 1024))
    }
  }
  // It fails for any folder it can't read or that has just gone, having told of the others.
  await ended
  return sizes
}

// Claude Code's program is named by its version.
const named = (name: string) => (/^\d+\.\d+\.\d+/.test(name) ? 'Claude Code' : name)
/** The processes here by the folder each works in, but for the git this agent itself looks at branches with. */
async function workingIn() {
  const own = (name: string, parent: string) => name === 'git' && Number(parent) === process.pid
  if (process.platform === 'linux') {
    const pids = (await readdir('/proc')).filter(name => /^\d+$/.test(name))
    const of = (pid: string) =>
      Promise.all([readlink(`/proc/${pid}/cwd`), readFile(`/proc/${pid}/stat`, 'utf8')]).then(
        ([cwd, stat]) => {
          const [, name, parent] = /\((.*)\) \S+ (\d+)/s.exec(stat) ?? ['', '', '']
          return own(name, parent) ? [] : [{ cwd, name: named(name) }]
        },
        () => [], // another user's, or just gone
      )
    return (await Promise.all(pids.map(of))).flat()
  }
  // For each process, a line with its parent (R), its name (c), then its folder (n); lsof fails if any has gone.
  const args = ['-bw', '-a', '-d', 'cwd', '-u', String(os.userInfo().uid), '-FRcn']
  const out = await quiet('lsof', args).catch(e => String(e.stdout ?? ''))
  let name = ''
  let parent = ''
  return out.split('\n').flatMap(line => {
    if (line[0] === 'R') parent = line.slice(1)
    if (line[0] === 'c') name = line.slice(1)
    return line[0] === 'n' && !own(name, parent) ? [{ cwd: line.slice(1), name: named(name) }] : []
  })
}

export function openStorage(host: Host) {
  const home = path.dirname(host.worktrees)
  let last: Storage | undefined

  /** The chat whose worktree it is, or is inside. */
  function chatOf(id: string) {
    const all = `${host.shown(host.worktrees)}/`
    const [first] = (id.startsWith(all) ? id.slice(all.length) : id).split('/')
    return TASK_ID.test(first) ? first : undefined
  }

  /** Every worktree: those git lists for the repositories, never their own checkouts, and the other folders among the
   * chats'. */
  async function find() {
    const own = await realpath(host.worktrees).catch(() => host.worktrees)
    const idOf = (dir: string) =>
      path.dirname(dir) === own && TASK_ID.test(path.basename(dir)) ? path.basename(dir) : host.shown(dir)
    const found = new Map<string, Found>()
    for (const repo of await host.repos()) {
      const [list, config] = await Promise.all([
        quiet('git', ['worktree', 'list', '--porcelain'], repo).catch(() => ''),
        quiet('git', ['config', '--get-regexp', '^branch\\.machinefish/'], repo).catch(() => ''),
      ])
      const pairs = config.split('\n').map((l): [string, string] => [l.split(' ', 1)[0], l.slice(l.indexOf(' ') + 1)])
      const main = await realpath(repo)
      for (const block of list.trim().split('\n\n').slice(1)) {
        const at = Object.fromEntries(block.split('\n').map(l => [l.split(' ', 1)[0], l.slice(l.indexOf(' ') + 1)]))
        const dir = await realpath(at.worktree).catch(() => '')
        const gitDir = await gitDirOf(dir)
        // Gone, or something else is at its path now.
        if (!dir || dir === main || !gitDir || !inside(gitDir, path.join(main, '.git', 'worktrees'))) continue
        const reason = at.locked === 'locked' ? '' : at.locked
        found.set(dir, {
          id: idOf(dir),
          dir,
          repo: main,
          gitDir,
          head: at.HEAD,
          branch: at.branch?.replace('refs/heads/', ''),
          hub: await readFile(hubFile(gitDir), 'utf8').catch(() => undefined),
          held: at.locked && (reason ? `Locked: ${reason}` : 'Locked'),
          config: new Map(pairs),
        })
      }
    }
    for (const entry of await readdir(own, { withFileTypes: true }).catch(() => [])) {
      const dir = path.join(own, entry.name)
      if (!entry.isDirectory() || found.has(dir)) continue
      const git = await lstat(path.join(dir, '.git')).catch(() => undefined)
      const held = git?.isDirectory() ? 'A repository of its own' : (await gitDirOf(dir)) && 'Of an unknown repository'
      const broken = git ? 'Its repository is gone' : 'Not a worktree any more'
      found.set(dir, { id: idOf(dir), dir, ...(held ? { held } : { broken }) })
    }
    return [...found.values()]
  }

  /** What git ignores in it, folders as a whole with a slash at the end. */
  const ignored = async (dir: string) =>
    (await quiet('git', ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'], dir))
      .split('\0')
      .filter(Boolean)
  const again = (file: string) => file.endsWith('/') && REBUILT.has(path.basename(file))
  /** The folders in it that a build or install makes again, without any that is or has another worktree. */
  async function rebuilt({ dir, repo }: Found, all: Found[]) {
    if (!repo) return []
    return (await ignored(dir))
      .filter(again)
      .map(f => path.join(dir, f.slice(0, -1)))
      .filter(d => !all.some(w => w.dir === d || inside(w.dir, d)))
  }

  /** Whether it's of a chat of another hub, which this one can't tell from no chat at all. */
  async function others({ id, hub }: Found) {
    if (!TASK_ID.test(id)) return false
    if (hub && host.hub()) return hub !== host.hub()
    const has = (data: string) => existsSync(path.join(data, 'tasks', id))
    const hubs = (await readdir(home).catch(() => [])).filter(name => /^hub-\d+$/.test(name))
    return !has(host.data) && [home, ...hubs.map(name => path.join(home, name))].some(has)
  }

  /** All but its sizes, as it is now. */
  async function stateOf(w: Found, working: { cwd: string; name: string }[]) {
    const { id, dir, repo, branch, head = '', config } = w
    const task = TASK_ID.test(id) ? id : undefined
    const chat = chatOf(id)
    const state = {
      id,
      path: host.shown(dir),
      repo: repo && host.shown(repo),
      branch,
      held: w.held ?? ((await others(w)) ? "Another hub's chat" : undefined),
      broken: w.broken,
      running: (chat && host.running(chat)) || undefined,
      use: working.find(p => p.cwd === dir || inside(p.cwd, dir))?.name,
      at: (await stat(dir)).mtimeMs,
      changes: 0,
      only: 0,
    }
    if (!repo || !w.gitDir) return state
    try {
      const args = ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=normal']
      const changed = (await quiet('git', args, dir)).split('\0').flatMap(l => (l ? [path.join(dir, l.slice(3))] : []))
      const files = [path.join(w.gitDir, 'logs', 'HEAD'), ...changed.slice(0, 100)]
      const times = await Promise.all(
        files.map(f =>
          lstat(f).then(
            s => s.mtimeMs,
            () => 0,
          ),
        ),
      )
      const own = `refs/heads/machinefish/${task}`
      const ref = (name: string) => quiet('git', ['rev-parse', '--verify', '-q', name], repo).then(s => s.trim())
      const [tip, base] = task
        ? await Promise.all([ref(own), ref(`refs/heads/${config?.get(baseKey(task))}`)].map(r => r.catch(() => '')))
        : []
      // Elsewhere is a branch that isn't an agent's, a tag, origin, or the branch it started from: other agents'
      // branches may go along with it.
      const except = ['machinefish/*', ...(branch ? [branch] : [])].map(b => `--exclude=${b}`)
      const revs = [head, ...(tip ? [tip] : []), '--not', ...(base ? [base] : []), ...except, '--branches']
      let only = Number(await quiet('git', ['rev-list', '--count', ...revs, '--tags', '--remotes'], repo))
      // Its branch says whether a chat's work is merged, so not while it has something else checked out.
      // Nor what a branch's work is in, by content, where no branch keeps its commits.
      const merged = task
        ? tip === head && (await host.merged(repo, head, task))
        : !!only && !!branch && host.merged(repo, head)
      if (await merged) only = 0
      const at = Math.max(...times) || state.at
      return { ...state, at, changes: changed.length, only, merged: (await merged) || undefined }
    } catch (e) {
      // Nothing can be said of what it holds.
      return { ...state, held: `Git can't read it: ${why(e)}` }
    }
  }

  async function look(list: Found[], all: Found[], more: string[] = []) {
    const again = await each(list, w => rebuilt(w, all).catch(() => []))
    const roots = [...list.map(w => w.dir), ...more]
    const [sizes, states] = await Promise.all([
      sizesOf(roots, [...roots, ...all.map(w => w.dir), ...again.flat()]),
      workingIn().then(working => each(list, w => stateOf(w, working))),
    ])
    const size = (dir: string) => sizes.get(dir) ?? 0
    const worktrees = list.map((w, i): Worktree => {
      // One inside another counts for itself only.
      const within = all.filter(o => inside(o.dir, w.dir))
      const nested = within.filter(o => !within.some(b => inside(o.dir, b.dir)))
      return {
        ...states[i],
        size: size(w.dir) - nested.reduce((sum, o) => sum + size(o.dir), 0),
        rebuildable: again[i].reduce((sum, d) => sum + size(d), 0),
      }
    })
    return { worktrees, size }
  }

  async function disk() {
    const { blocks, bavail, bsize } = await statfs(home)
    return { total: blocks * bsize, free: bavail * bsize }
  }

  async function all(): Promise<Storage> {
    const found = await find()
    const names = (await readdir(home)).filter(name => name !== path.basename(host.worktrees))
    const { worktrees, size } = await look(
      found,
      found,
      names.map(name => path.join(home, name)),
    )
    const kept = new Map<string, number>()
    for (const name of names) {
      const what = NAMES.find(([of]) => of.test(name))?.[1] ?? 'Settings'
      kept.set(what, (kept.get(what) ?? 0) + size(path.join(home, name)))
    }
    return {
      at: Date.now(),
      ...(await disk()),
      kept: [...kept].map(([name, size]) => ({ name, size })).sort((a, b) => b.size - a.size),
      worktrees,
    }
  }

  // One at a time, so a measurement doesn't bring back what was removed meanwhile.
  let turn: Promise<unknown> = Promise.resolve()
  const next = <T>(work: () => Promise<T>) => {
    const done = turn.then(work)
    turn = done.catch(() => {})
    return done
  }
  let measuring: Promise<Storage> | undefined

  /** Why a chat's worktree can't go with it; closing the chat keeps its changes, and its branch unless it's `lost`. */
  async function bar(w: Found, found: Found[], working: { cwd: string; name: string }[], lost: boolean) {
    const now = await stateOf(w, working)
    if (now.held) return now.held
    if (now.running) return 'An agent is working in it'
    if (now.use) return `${now.use} is running in it`
    if (!w.branch && now.only && !lost) return 'It has commits that are on no branch'
    for (const inner of found.filter(o => inside(o.dir, w.dir))) {
      const { changes, only } = await stateOf(inner, working)
      if (changes || (only && !inner.branch)) return `The worktree ${host.shown(inner.dir)} inside it holds work`
    }
  }

  /** Frees or removes one, as it is now; fails with why it mustn't go. */
  async function act(id: string, free: boolean, broken: boolean, safe: boolean) {
    const found = await find()
    const w = found.find(w => w.id === id)
    if (!w) {
      if (free) throw new Error("It isn't there any more")
      return
    }
    const now = await stateOf(w, await workingIn())
    if (now.held) throw new Error(now.held)
    if (now.use && !now.running) throw new Error(`${now.use} is running in it`)
    const nested = found.some(o => inside(o.dir, w.dir))
    if (safe) {
      if (!w.hub || w.hub !== host.hub()) throw new Error("Nothing says it's this machinefish's; ask the user")
      if (now.changes || now.only) throw new Error('It holds work; ask the user')
      const own = (await ignored(w.dir)).filter(f => !again(f) && !LITTER.test(f))
      if (own.length && !free) throw new Error(`It has files git ignores (${own.slice(0, 3).join(', ')}); ask the user`)
    }
    const going = await rebuilt(w, found)
    // A bare one has no .git, but a HEAD.
    const isRepo = ['(', '-name', '.git', '-o', '-name', 'HEAD', '-type', 'f', ')', '-print', '-quit']
    const repos = await each(going, d => quiet('find', [d, ...isRepo]).catch(() => d))
    const kept = going.filter((_, i) => repos[i]).map(d => path.relative(w.dir, d))
    // Last, with nothing awaited after it: a run that starts later waits for this.
    const chat = chatOf(id)
    if (chat && host.running(chat)) throw new Error('An agent is working in it')
    if (free) {
      if (w.broken) throw new Error(w.broken)
      // Unless a link has taken the place of a folder on the way there.
      for (const [i, d] of going.entries())
        if (!repos[i] && (await realpath(d).catch(() => '')) === d) await rm(d, { recursive: true, force: true })
    }
    if (kept.length) throw new Error(`There is a repository in ${kept.join(', ')}`)
    if (free) return
    if (nested) throw new Error('Another worktree is inside it')
    if (w.broken) {
      // Git can't say what was in it, so it goes only if the user says so.
      if (!broken) throw new Error(`${w.broken}, so what its files hold can't be told`)
      return rm(w.dir, { recursive: true, force: true })
    }
    if (now.changes) throw new Error('It has uncommitted changes')
    if (!w.branch && now.only) throw new Error('It has commits that are on no branch')
    // Unforced, git looks again itself.
    await quiet('git', ['worktree', 'remove', w.dir], w.repo)
  }

  return {
    measure: () => {
      measuring ??= next(async () => {
        last = await all()
        return last
      }).finally(() => {
        measuring = undefined
      })
      return measuring
    },
    /** Which of these chats have a worktree that has to stay. */
    check: async (ids: string[], { remove, discard }: StorageAct) => {
      const [found, working] = await Promise.all([find(), workingIn()])
      const refused = await each(
        found.filter(w => ids.includes(w.id)),
        async w => ({ id: w.id, why: await bar(w, found, working, !!discard && !!remove?.includes(w.id)) }),
      )
      return { refused: refused.flatMap(({ id, why }): Refused[] => (why ? [{ id, why }] : [])) }
    },
    /** Frees the rebuildable folders of worktrees, or removes those no chat owns, after the chats being closed;
     * then measures again only what that changed. `broken`: those git can't read go too. */
    change: ({ free, remove = [], broken, safe }: StorageAct) =>
      next(async () => {
        const ids = free ?? remove
        const refused: Refused[] = []
        for (const id of new Set(ids))
          await host
            .inTurn(chatOf(id) ?? id, () => act(id, !!free, !!broken, !!safe?.includes(id)))
            .catch(e => refused.push({ id, why: why(e) }))
        await host.settled()
        if (last) {
          const found = await find()
          const touched = found.filter(w => ids.includes(w.id))
          const { worktrees } = await look(touched, found)
          const rest = last.worktrees.filter(w => !ids.includes(w.id) && found.some(f => f.id === w.id))
          last = { ...last, ...(await disk()), worktrees: [...rest, ...worktrees] }
        } else last = await all()
        return { storage: last, refused }
      }),
  }
}

// Recorded at creation: the branch the task forked from, or the commit if HEAD was detached.
export const baseKey = (id: string) => `branch.machinefish/${id}.machinefishbase`
// The id of the hub whose chat it is, as several can run chats on one computer. In the worktree's own git folder:
// settings of its branch would go along if that is renamed.
export const hubFile = (gitDir: string) => path.join(gitDir, 'machinefishhub')
