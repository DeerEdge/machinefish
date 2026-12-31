import { type ChildProcess, spawn } from 'node:child_process'

let caffeine: ChildProcess | undefined
/** Keeps this Mac from sleeping by itself while `busy`, which would stop its agents midway; with its lid closed it
 * still does. */
export function stayAwake(busy: boolean) {
  if (process.platform !== 'darwin' || busy === !!caffeine) return
  if (!busy) {
    caffeine?.kill()
    caffeine = undefined
    return
  }
  // -w: it ends with this process, however that ends.
  const child = spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' })
  caffeine = child
  const gone = () => {
    if (caffeine === child) caffeine = undefined
  }
  child.on('error', gone).on('exit', gone)
}
