import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { renameSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { app } from 'electron'

const exec = promisify(execFile)
// Electron's fs treats .asar archives as folders and can't delete an app bundle, so the system rm does.
const remove = (p: string) => exec('rm', ['-rf', p]).catch(() => {})
const LATEST = 'https://api.github.com/repos/DeerEdge/machinefish/releases/latest'
// …/machinefish.app/Contents/MacOS/machinefish
const bundle = path.resolve(process.execPath, '../../..')

export type Update = {
  version: string
  current: string
  page: string
  dmg?: { url: string; digest?: string }
  /** Downloaded and waiting next to this app for a restart. */
  staged?: boolean
}

const newer = (a: string, b: string) => {
  const [x, y] = [a, b].map(v => v.split('.').map(Number))
  const i = x.findIndex((n, i) => n !== y[i])
  return i >= 0 && x[i] > (y[i] ?? 0)
}

/** The latest GitHub release, when it's newer than this packaged app. */
export async function checkUpdate(): Promise<Update | undefined> {
  if (!app.isPackaged) return
  const res = await fetch(LATEST, { headers: { accept: 'application/vnd.github+json' } })
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`)
  const release = (await res.json()) as {
    tag_name: string
    html_url: string
    assets: { name: string; browser_download_url: string; digest?: string }[]
  }
  const version = release.tag_name.replace(/^v/, '')
  if (!newer(version, app.getVersion())) return
  const arm = process.arch === 'arm64'
  const asset = release.assets.find(a => a.name.endsWith('.dmg') && a.name.includes('arm64') === arm)
  const dmg = asset && { url: asset.browser_download_url, digest: asset.digest }
  return { version, current: app.getVersion(), page: release.html_url, dmg }
}

/** Downloads the release's app next to this one (macOS), reporting the download's progress (0–1). It isn't swapped
 * in yet: the running hub serves the UI from this bundle's resources. */
export async function stageUpdate({ dmg }: Update, progress: (done: number) => void) {
  if (process.platform !== 'darwin' || !dmg) throw new Error('No macOS download in this release')
  const res = await fetch(dmg.url)
  if (!res.ok) throw new Error(`Download failed: ${res.status}`)
  const total = Number(res.headers.get('content-length'))
  const chunks: Buffer[] = []
  let got = 0
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    chunks.push(Buffer.from(chunk))
    got += chunk.length
    if (total) progress(got / total)
  }
  const bytes = Buffer.concat(chunks)
  if (dmg.digest && dmg.digest !== `sha256:${createHash('sha256').update(bytes).digest('hex')}`)
    throw new Error("The download doesn't match the release's checksum")
  const dir = await mkdtemp(path.join(os.tmpdir(), 'machinefish-update-'))
  const mount = path.join(dir, 'mount')
  try {
    await writeFile(path.join(dir, 'update.dmg'), bytes)
    await exec('hdiutil', ['attach', path.join(dir, 'update.dmg'), '-nobrowse', '-readonly', '-mountpoint', mount])
    // A copy left by an earlier attempt would merge into this one.
    await remove(`${bundle}.new`)
    try {
      await exec('ditto', [path.join(mount, 'machinefish.app'), `${bundle}.new`])
    } finally {
      await exec('hdiutil', ['detach', mount, '-force'])
    }
  } finally {
    await remove(dir)
  }
}

/** Swaps the staged app in for this one, as the app quits: synchronously, so it's done before the process exits.
 * By rename, so a failure leaves a working app; the running one keeps its open files. */
export function applyUpdate() {
  renameSync(bundle, `${bundle}.old`)
  try {
    renameSync(`${bundle}.new`, bundle)
  } catch (e) {
    renameSync(`${bundle}.old`, bundle)
    throw e
  }
  execFileSync('rm', ['-rf', `${bundle}.old`])
}
