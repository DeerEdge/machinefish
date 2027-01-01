// What the Git drawer shows of a worktree, and what it does there.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import type { GitAct, GitCommit, GitFile, GitShown, GitState } from '@machinefish/protocol'

const MAX_FILES = 500
const MAX_DIFF = 2 << 20
// An untracked file's lines are counted by reading it, so only so many, of up to so many bytes.
const MAX_READ = 100
const MAX_SIZE = 1 << 20
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/

/** Runs git without the repository's hooks, which an agent could have written (see NO_HOOKS in index.ts), the locks a
 * mere look would take from an agent's own git, or a prompt nobody would see. */
async function git(args: string[], cwd: string, input?: string, env?: NodeJS.ProcessEnv) {
  const fixed = ['--no-optional-locks', '-c', 'core.hooksPath=/dev/null', '-c', 'core.quotePath=false']
  const done = promisify(execFile)('git', [...fixed, ...args], {
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', LC_ALL: 'C', ...env },
    timeout: 120_000,
    maxBuffer: 64 << 20,
  })
  done.child.stdin?.on('error', () => {})
  done.child.stdin?.end(input)
  return (await done).stdout
}
const line = async (args: string[], cwd: string) => (await git(args, cwd)).trim()
const maybe = (args: string[], cwd: string) => line(args, cwd).catch(() => '')

/** `--numstat -z`: each file's lines added and deleted, a renamed one by its new path. */
function numstat(out: string) {
  const counts = new Map<string, Pick<GitFile, 'add' | 'del'>>()
  const parts = out.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const [, add, del, name] = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(parts[i]) ?? []
    if (add === undefined) continue
    const file = name || parts[i + 2]
    if (!name) i += 2
    counts.set(file, add === '-' ? {} : { add: Number(add), del: Number(del) })
  }
  return counts
}

/** An untracked file's text, unless it's big or binary. */
async function textOf(file: string) {
  const info = await lstat(file).catch(() => undefined)
  if (!info?.isFile() || info.size > MAX_SIZE) return
  const text = await readFile(file, 'utf8').catch(() => '\0')
  return text.includes('\0') ? undefined : text
}
const linesOf = (text: string) => (text ? text.replace(/\n$/, '').split('\n') : [])

/** `git status --porcelain=v2 --branch -z`, with each file's line counts. */
async function readStatus(dir: string) {
  const [status, diff] = await Promise.all([
    git(['status', '--porcelain=v2', '--branch', '--untracked-files=all', '-z'], dir),
    // Before the first commit there's no HEAD to compare with.
    git(['diff', '--no-ext-diff', '--no-textconv', '--numstat', '-M', '-z', 'HEAD'], dir).catch(() => ''),
  ])
  const counts = numstat(diff)
  const head: Record<string, string> = {}
  const files: GitFile[] = []
  const untracked: string[] = []
  const parts = status.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]
    const kind = entry[0]
    if (kind === '#') {
      const [, key, value] = /^# branch\.(\S+) (.*)$/.exec(entry) ?? []
      if (key) head[key] = value
    } else if (kind === '?') {
      untracked.push(entry.slice(2))
      files.push({ path: entry.slice(2), status: 'A' })
    } else if (kind === '1' || kind === '2' || kind === 'u') {
      // The path comes after 8 fields, 9 for a rename (whose old path is the next part), 10 for a conflict.
      const name = entry
        .split(' ')
        .slice(kind === '1' ? 8 : kind === '2' ? 9 : 10)
        .join(' ')
      if (kind === '2') i++
      const [x, y] = entry.slice(2, 4)
      const letter = kind === 'u' ? 'U' : y === 'D' ? 'D' : x === '.' ? y : x
      const known = letter === 'C' ? 'A' : letter === 'T' ? 'M' : letter
      files.push({ path: name, status: known as GitFile['status'], ...counts.get(name) })
    }
  }
  const fresh = new Set(untracked)
  for (const f of files.filter(f => fresh.has(f.path)).slice(0, MAX_READ)) {
    const text = await textOf(path.join(dir, f.path))
    if (text !== undefined) Object.assign(f, { add: linesOf(text).length, del: 0 })
  }
  return { head, files, untracked }
}

/** Newest first, but never a parent before its children, as clocks that disagree would have it. */
function inOrder(commits: GitCommit[]) {
  const of = new Map(commits.map(c => [c.sha, c]))
  const children = new Map<string, number>()
  for (const c of commits) for (const p of new Set(c.parents)) children.set(p, (children.get(p) ?? 0) + 1)
  const ready = commits.filter(c => !children.get(c.sha)).sort((a, b) => a.at - b.at)
  const out: GitCommit[] = []
  for (let c = ready.pop(); c; c = ready.pop()) {
    out.push(c)
    for (const sha of new Set(c.parents)) {
      const left = (children.get(sha) ?? 0) - 1
      children.set(sha, left)
      const parent = of.get(sha)
      if (left || !parent) continue
      let i = ready.length
      while (i && ready[i - 1].at > parent.at) i--
      ready.splice(i, 0, parent)
    }
  }
  return out
}

/** The branch's own remote branch (`upstream`), the one it was made from or tracks (`from`) and origin's main one. */
async function branches(dir: string, branch: string | undefined, tracked = '') {
  const likely = ['remotes/origin/main', 'remotes/origin/master', 'heads/main', 'heads/master'].map(r => `refs/${r}`)
  const [named, listed, there] = await Promise.all([
    maybe(['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'], dir),
    maybe(['for-each-ref', '--format=%(refname)', ...likely], dir),
    tracked && maybe(['rev-parse', '--verify', '-q', `refs/remotes/${tracked}^{commit}`], dir),
  ])
  const found = named || likely.find(r => listed.split('\n').includes(r))
  const main = found?.replace(/^refs\/(heads|remotes)\//, '')
  // A branch made from origin/main tracks it, but pushing there would put its work on main.
  const upstream = there && tracked.slice(tracked.indexOf('/') + 1) === branch ? tracked : undefined
  const from = there ? tracked : found?.startsWith('refs/remotes/') ? main : undefined
  return { upstream, from, main }
}

const views = new Map<string, Promise<{ key: string; state?: GitState }>>()
/** What the drawer shows of the worktree at `dir`; only its key when that's the one the asker has. Asked again while
 * it reads, by another window say, it answers both. `taskOf`: the chat whose worktree a path is. */
export function gitView(
  dir: string,
  limit: number,
  known: string | undefined,
  taskOf: (dir: string) => string | undefined,
  shown: (dir: string) => string,
) {
  const ask = `${dir}\n${limit}\n${known}`
  let view = views.get(ask)
  if (!view) {
    view = read(dir, limit, known, taskOf, shown).finally(() => views.delete(ask))
    views.set(ask, view)
  }
  return view
}
async function read(
  dir: string,
  limit: number,
  known: string | undefined,
  taskOf: (dir: string) => string | undefined,
  shown: (dir: string) => string,
) {
  const [{ head: top, files }, refList, treeList, gitDirs] = await Promise.all([
    readStatus(dir),
    git(
      [
        'for-each-ref',
        '--format=%(objectname) %(*objectname) %(symref) %(refname)',
        'refs/heads',
        'refs/remotes',
        'refs/tags',
      ],
      dir,
    ),
    git(['worktree', 'list', '--porcelain'], dir),
    line(['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'], dir),
  ])
  const heard = gitDirs.split('\n').map(d =>
    stat(path.join(d, 'FETCH_HEAD')).then(
      s => s.mtimeMs,
      () => 0,
    ),
  )
  // Two edits can leave the same line counts.
  const edited = files.slice(0, MAX_FILES).map(f =>
    lstat(path.join(dir, f.path)).then(
      ({ mtimeMs, size }) => [mtimeMs, size],
      () => 0,
    ),
  )
  const fetched = Math.max(...(await Promise.all(heard))) || undefined
  // A remote added or removed.
  const config = await stat(path.join(gitDirs.split('\n')[1], 'config')).then(
    s => s.mtimeMs,
    () => 0,
  )
  const key = createHash('sha1')
    .update(JSON.stringify([top, files, await Promise.all(edited), refList, treeList, fetched, config, limit]))
    .digest('hex')
  if (key === known) return { key }

  const refs = refList
    .split('\n')
    .map(r => /^(\S+) (\S*) (\S*) refs\/(heads|remotes|tags)\/(.*)$/.exec(r))
    // origin/HEAD only names another.
    .filter(m => m && !m[3])
    .map(m => {
      const [, sha, peeled, , kind, name] = m as RegExpExecArray
      const kinds = { heads: 'branch', remotes: 'remote', tags: 'tag' } as const
      return { name, sha: peeled || sha, kind: kinds[kind as keyof typeof kinds] }
    })
  const worktrees = treeList.split('\n\n').flatMap(block => {
    const field = (name: string) => new RegExp(`^${name} (.*)$`, 'm').exec(block)?.[1]
    const at = field('worktree')
    // One whose folder is gone.
    if (!at || /^prunable/m.test(block)) return []
    const branch = field('branch')?.replace('refs/heads/', '')
    return [{ path: shown(at), head: field('HEAD') ?? '', branch, task: taskOf(at) }]
  })
  const head = SHA.test(top.oid) ? top.oid : ''
  const branch = top.head === '(detached)' ? undefined : top.head
  const count = async (...range: string[]) =>
    head ? Number(await maybe(['rev-list', '--count', ...range, '--'], dir)) || 0 : 0
  const where = async () => {
    const [found, remotes] = await Promise.all([branches(dir, branch, top.upstream), maybe(['remote'], dir)])
    const { upstream, from } = found
    const [ahead, behind] = await Promise.all([
      upstream ? count(`${upstream}..HEAD`) : remotes ? count('HEAD', '--not', '--remotes') : 0,
      from ? count(`HEAD..${from}`) : 0,
    ])
    return { ...found, remote: remotes ? (true as const) : undefined, ahead, behind }
  }
  const tips = [...new Set([head, ...worktrees.map(w => w.head)])].filter(sha => SHA.test(sha) && !/^0+$/.test(sha))
  // By date, which git gives as it goes: its own topological order reads the whole history first.
  const all = ['--branches', '--remotes', '--tags', ...tips, '--']
  const [{ upstream, from, main, remote, ahead, behind }, log] = await Promise.all([
    where(),
    refs.length || tips.length ? git(['log', '-z', `-${limit + 1}`, '--format=%H%n%P%n%an%n%ct%n%s', ...all], dir) : '',
  ])
  const commits = log
    .split('\0')
    .filter(Boolean)
    .map(c => {
      const [sha, parents, author, at, ...subject] = c.split('\n')
      return {
        sha,
        parents: parents.split(' ').filter(Boolean),
        author,
        at: Number(at) * 1000,
        subject: subject.join(' '),
      }
    })
  const state: GitState = {
    repo: worktrees[0]?.path ?? shown(dir),
    branch,
    head,
    remote,
    upstream,
    from,
    ahead,
    behind,
    files: files.slice(0, MAX_FILES),
    changed: files.length,
    worktrees,
    refs,
    main,
    commits: inOrder(commits.slice(0, limit)),
    more: commits.length > limit,
    fetched,
  }
  return { key, state }
}

const cut = (diff: string) =>
  diff.length > MAX_DIFF ? `${diff.slice(0, diff.lastIndexOf('\n', MAX_DIFF))}\n… diff truncated` : diff

/** What a commit changed, a merge against the branch it was made on; or, without one, what isn't committed. */
export async function gitShow(dir: string, sha?: string): Promise<GitShown> {
  const how = ['--no-ext-diff', '--no-textconv', '-M']
  if (!sha) {
    const { files, untracked } = await readStatus(dir)
    const diffs = [await git(['diff', ...how, 'HEAD'], dir).catch(() => '')]
    for (const file of untracked.slice(0, MAX_READ)) {
      const text = await textOf(path.join(dir, file))
      if (text === undefined) continue
      const lines = linesOf(text)
      const at = lines.length ? `--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,${lines.length} @@\n` : ''
      diffs.push(`diff --git a/${file} b/${file}\nnew file mode 100644\n${at}${lines.map(l => `+${l}\n`).join('')}`)
    }
    return { files: files.slice(0, MAX_FILES), diff: cut(diffs.join('')) }
  }
  if (!SHA.test(sha)) throw new Error('not a commit')
  const show = (...what: string[]) =>
    git(['show', '-m', '--first-parent', '--format=', ...how, ...what, sha, '--'], dir)
  const [message, names, counts, diff] = await Promise.all([
    line(['show', '-s', '--format=%B', sha, '--'], dir),
    show('--name-status', '-z'),
    show('--numstat', '-z'),
    show('--patch'),
  ])
  const counted = numstat(counts)
  const files: GitFile[] = []
  const parts = names.split('\0').map(p => p.replace(/^\n/, ''))
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const letter = parts[i][0]
    // A rename or copy gives its old path first.
    if (letter === 'R' || letter === 'C') i++
    const file = parts[i + 1]
    const status = letter === 'C' ? 'A' : letter === 'T' ? 'M' : letter
    files.push({ path: file, status: status as GitFile['status'], ...counted.get(file) })
  }
  return { sha, message, files: files.slice(0, MAX_FILES), diff: cut(diff) }
}

/** Whether the worktree is in the middle of a merge, revert or the like, which isn't this drawer's to end. */
const midway = async (dir: string) => {
  const gitDir = await line(['rev-parse', '--path-format=absolute', '--git-dir'], dir)
  const marks = ['MERGE_HEAD', 'REVERT_HEAD', 'CHERRY_PICK_HEAD', 'rebase-merge', 'rebase-apply']
  return marks.some(m => existsSync(path.join(gitDir, m)))
}
/** Fails if going from one commit to another would write over a file git doesn't keep: merges do so silently where it's
 * ignored. */
async function spare(dir: string, from: string, to: string, what: string) {
  const added = (await git(['diff', '--name-only', '--no-renames', '--diff-filter=A', '-z', from, to, '--'], dir))
    .split('\0')
    .filter(Boolean)
  // A file may be where one of their folders goes, too.
  const places = new Map<string, boolean>()
  for (const file of added)
    for (let at = file, own = true; at !== '.'; at = path.dirname(at), own = false) places.set(at, own)
  const there: string[] = []
  for (const [place, own] of places) {
    const info = await lstat(path.join(dir, place)).catch(() => undefined)
    if (info && (own || !info.isDirectory())) there.push(place)
  }
  // A few at a time, as a command takes only so many.
  while (there.length) {
    const list = await git(['--literal-pathspecs', 'ls-files', '--others', '-z', '--', ...there.splice(0, 1000)], dir)
    const [lost] = list.split('\0')
    if (lost) throw new Error(`${what} would write over ${lost}, which git doesn't keep. Move it away first.`)
  }
}
/** Runs a merge or a revert that leaves the worktree as it was unless it goes through. */
async function whole(args: string[], dir: string, what: string) {
  if (await midway(dir)) throw new Error('A merge, rebase or revert is under way here; finish or abort it first')
  try {
    await git(args, dir)
  } catch (e) {
    if (!(await midway(dir))) throw e
    const files = (await maybe(['diff', '--name-only', '--diff-filter=U'], dir)).split('\n').filter(Boolean)
    await git([args[0], '--abort'], dir)
    const some = files.slice(0, 3).join(', ') + (files.length > 3 ? ` and ${files.length - 3} more` : '')
    throw new Error(`${what} conflicts in ${some}, so nothing changed. A chat here can do it and resolve them.`)
  }
}

/** Does what a button of the drawer asks; resolves to what it did, for the user. */
export async function gitAct(dir: string, asked: GitAct): Promise<string> {
  const { head: top, files } = await readStatus(dir)
  const branch = top.head === '(detached)' ? undefined : top.head
  const born = SHA.test(top.oid)
  const short = (sha: string) => sha.slice(0, 7)
  if (asked.act === 'fetch') {
    await git(['fetch'], dir)
    return 'Fetched'
  }
  if (asked.act === 'commit') {
    if (typeof asked.message !== 'string' || !asked.message.trim()) throw new Error('A commit needs a message')
    // Adding a file settles its conflict, markers and all.
    if (files.some(f => f.status === 'U')) throw new Error('Resolve the conflicts first')
    if (!files.length) throw new Error('Nothing to commit')
    await git(['add', '--all'], dir)
    await git(['commit', '-F', '-'], dir, asked.message)
    return `Committed ${await line(['rev-parse', '--short', 'HEAD'], dir)}`
  }
  if (!born) throw new Error('There are no commits yet')
  if (asked.act === 'pull') {
    await git(['fetch'], dir)
    const { from } = await branches(dir, branch, top.upstream)
    if (!from) throw new Error('There is no remote branch to pull from')
    const before = await line(['rev-parse', 'HEAD'], dir)
    await spare(dir, 'HEAD', from, 'Pulling')
    await whole(['merge', '--no-edit', from], dir, `Merging ${from}`)
    const after = await line(['rev-parse', 'HEAD'], dir)
    return before === after ? `Up to date with ${from}` : `Pulled from ${from}`
  }
  if (asked.act === 'push') {
    if (!branch) throw new Error('This worktree is on no branch, so there is nothing to push')
    const { upstream } = await branches(dir, branch, top.upstream)
    const remote = upstream?.split('/')[0] ?? 'origin'
    await git(['push', '-u', remote, `refs/heads/${branch}:refs/heads/${branch}`], dir)
    return `Pushed to ${remote}/${branch}`
  }
  if (asked.act === 'discard') {
    if (!files.length) return 'Nothing to discard'
    // Kept as a commit on no branch, which git holds on to for two weeks or so.
    // What was staged may be nowhere else, if the file was changed again since; none while a merge conflicts.
    const index = await maybe(['write-tree'], dir)
    await git(['add', '--all'], dir)
    const tree = await line(['write-tree'], dir)
    const by = { GIT_AUTHOR_NAME: 'machinefish', GIT_AUTHOR_EMAIL: 'machinefish@localhost' }
    const who = { ...by, GIT_COMMITTER_NAME: by.GIT_AUTHOR_NAME, GIT_COMMITTER_EMAIL: by.GIT_AUTHOR_EMAIL }
    const keep = async (what: string) =>
      (await git(['commit-tree', '-p', 'HEAD', '-m', 'Discarded changes', what], dir, '', who)).trim()
    const between = async (a: string, b: string) =>
      (await git(['diff', '--name-only', '--no-renames', '-z', a, b, '--'], dir)).split('\0').filter(Boolean)
    const later = index && index !== tree ? await between(index, tree) : []
    const staged = later.length && (await between('HEAD', index)).some(f => later.includes(f)) && (await keep(index))
    const kept = await keep(tree)
    await spare(dir, tree, 'HEAD', 'Discarding')
    await git(['reset', '--hard'], dir)
    const also = staged ? `, and ${short(staged)} what was staged` : ''
    return `Discarded. For about two weeks, git cherry-pick -n ${short(kept)} brings it back${also}`
  }
  if (asked.act !== 'undo' && asked.act !== 'revert') throw new Error('unknown action')
  if (!SHA.test(asked.sha)) throw new Error('not a commit')
  const parents = (await line(['rev-list', '--parents', '-1', asked.sha, '--'], dir)).split(' ').slice(1)
  if (asked.act === 'undo') {
    if (asked.sha !== top.oid) throw new Error('There is a newer commit now; look again first')
    if (parents.length !== 1)
      throw new Error(`Can't undo ${parents.length ? 'a merge; revert it instead' : 'the first commit'}`)
    if (await maybe(['branch', '--remotes', '--contains', asked.sha], dir))
      throw new Error("It's pushed already, so undoing it would part this branch from origin's; revert it instead")
    if (await midway(dir)) throw new Error('A merge, rebase or revert is under way here; finish or abort it first')
    await git(['reset', '--soft', 'HEAD~1'], dir)
    return `Undid ${short(asked.sha)}; its changes are uncommitted again`
  }
  if (
    !(await git(['merge-base', '--is-ancestor', asked.sha, 'HEAD'], dir).then(
      () => true,
      () => false,
    ))
  )
    throw new Error(`${short(asked.sha)} isn't in this branch`)
  if (parents.length) await spare(dir, asked.sha, `${asked.sha}^`, 'Reverting it')
  const mainline = parents.length > 1 ? ['-m', '1'] : []
  await whole(['revert', '--no-edit', ...mainline, asked.sha], dir, `Reverting ${short(asked.sha)}`)
  return `Reverted ${short(asked.sha)}`
}
