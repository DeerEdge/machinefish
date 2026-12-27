import { useEffect, useState } from 'react'
import s from './Dialog.module.css'
import { onPhone } from './hub'
import c from './Phone.module.css'

const code = onPhone && /^#pair=([\w-]+)$/.exec(location.hash)?.[1]
// Out of the address bar and history at once, as it lets a phone in.
if (code) history.replaceState(null, '', location.pathname)

/** Whether this page may use the hub: always on its own computer, elsewhere once paired. Unanswered, the app tries on. */
export const mayOpen = async () =>
  !onPhone ||
  fetch('/phone/me').then(
    res => res.ok,
    () => true,
  )

/** What a phone that isn't paired, or no longer, shows instead of the app. */
export function PairPhone() {
  const [error, setError] = useState('')
  // A new link opened in this very tab only changes the hash.
  useEffect(() => {
    const reload = () => location.reload()
    window.addEventListener('hashchange', reload)
    return () => window.removeEventListener('hashchange', reload)
  }, [])
  async function pair(form: FormData) {
    const res = await fetch('/phone/pair', {
      method: 'POST',
      body: JSON.stringify({ code, name: form.get('name') }),
    }).catch(() => undefined)
    if (res?.ok) location.reload()
    else
      setError(
        res ? 'This code was used or has expired. Make a new one on your computer.' : "Can't reach your computer.",
      )
  }
  return (
    <main className={c.page}>
      <div className={s.start}>
        <h2>Pair this phone</h2>
        {code ? (
          <form className={s.form} action={pair}>
            <label>
              Name
              <input
                name="name"
                required
                maxLength={50}
                defaultValue={/iPhone|iPad|Android/.exec(navigator.userAgent)?.[0] ?? 'Phone'}
              />
            </label>
            {error && (
              <span role="alert" className={s.error}>
                {error}
              </span>
            )}
            <footer>
              <button type="submit" className={s.primary}>
                Pair
              </button>
            </footer>
          </form>
        ) : (
          <p>Open Settings, Phone on your computer and scan the code.</p>
        )}
      </div>
    </main>
  )
}
