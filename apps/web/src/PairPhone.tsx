import { PHONE_SITE } from '@machinefish/protocol'
import { useEffect, useState } from 'react'
import s from './Dialog.module.css'
import { onPhone } from './hub'
import c from './Phone.module.css'
import { useTheme } from './theme'

const [, action, code = ''] = (onPhone && /^#(pair|open)=([\w.-]+)$/.exec(location.hash)) || []
// Out of the address bar and history at once, as it lets a phone in.
if (action) history.replaceState(null, '', location.pathname)

const post = (to: string, body: object) =>
  fetch(`/phone/${to}`, { method: 'POST', body: JSON.stringify(body) }).catch(() => undefined)

/** Whether this page may use the hub: always on its own computer, elsewhere once paired. Unanswered, the app tries on. */
export async function mayOpen() {
  if (!onPhone) return true
  if (action === 'open') {
    const [id, time, proof] = code.split('.')
    await post('open', { id, time, proof })
  }
  if (action === 'pair') return false
  return fetch('/phone/me').then(
    res => res.ok,
    () => true,
  )
}

/** Asks the computer to let this phone in, and goes on once the user allowed it there; resolves to why not. `show`: the
 * number to compare meanwhile. */
async function pair(show: (check: string) => void) {
  const nonce = crypto.randomUUID()
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${code}.${nonce}`))
  // As the hub works it out.
  show(String(new DataView(hash).getUint32(0) % 1_000_000).padStart(6, '0'))
  const name = /iPhone|iPad|Android/.exec(navigator.userAgent)?.[0]
  const res = await post('pair', { code, nonce, name })
  if (res?.status === 204) location.reload()
  else if (res?.ok) location.replace((await res.json()).link)
  else
    return res
      ? "That didn't pair: it wasn't allowed in time, or the code was used or is over a minute old. Press Add phone on your computer and scan again."
      : "Can't reach your computer."
}

/** What a phone that isn't paired, or no longer, shows instead of the app. */
export function PairPhone() {
  const [check, setCheck] = useState('')
  const [error, setError] = useState<string>()
  useTheme()
  useEffect(() => {
    if (action === 'pair') pair(setCheck).then(setError)
    // A new link opened in this very tab only changes the hash.
    const reload = () => location.reload()
    window.addEventListener('hashchange', reload)
    return () => window.removeEventListener('hashchange', reload)
  }, [])
  const asking = check && !error
  return (
    <main className={c.page}>
      <div className={s.start}>
        <h2>{asking ? 'Allow this phone on your computer' : 'Pair this phone'}</h2>
        {asking ? (
          <div className={s.form}>
            <output className={c.check}>{spaced(check)}</output>
            <p className={s.muted}>Press Allow there only if it shows this same number.</p>
          </div>
        ) : error ? (
          <p role="alert">{error}</p>
        ) : (
          <p>
            On your computer, open Settings, Phone, press Add phone and scan the code. Paired already?{' '}
            <a href={PHONE_SITE}>Open your computer</a>
          </p>
        )}
      </div>
    </main>
  )
}
export const spaced = (check: string) => `${check.slice(0, 3)} ${check.slice(3)}`
