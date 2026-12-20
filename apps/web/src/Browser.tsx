import { ArrowLeft, ArrowRight, RotateCw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import s from './Browser.module.css'

/** The parts of Electron's <webview> element this uses; main.ts takes the app's preload and powers away from it. */
type WebView = HTMLWebViewElement & {
  loadURL(url: string): Promise<void>
  goBack(): void
  goForward(): void
  reload(): void
  canGoBack(): boolean
  canGoForward(): boolean
}

/** Where the address bar's text goes: a web address as typed, a bare host over HTTPS (over HTTP for a dev server on
 * this computer, which rarely has TLS), anything else a search. */
function urlOf(text: string) {
  if (/^https?:\/\//i.test(text)) return text
  if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(text)) return `http://${text}`
  if (/^[^\s/]+\.\S+$/.test(text)) return `https://${text}`
  return `https://www.google.com/search?q=${encodeURIComponent(text)}`
}

type Props = {
  url?: string
  /** It takes the keyboard as it opens, when it has no page yet. */
  focus?: boolean
  /** The page it moved to, or that page's title. */
  onChange: (fields: { url?: string; title?: string }) => void
  /** The page was clicked or tabbed into, which the block around it can't see. */
  onFocus: () => void
  /** A block is being dragged: the page is covered so the drop lands on the block, not in the page. */
  covered: boolean
}

/** A web page with back, forward, reload and an address bar, Wave-style. */
export function Browser({ url, focus, onChange, onFocus, covered }: Props) {
  const view = useRef<WebView>(null)
  const input = useRef<HTMLInputElement>(null)
  // Changed only when loadURL can't be used (see go): Electron itself keeps the attribute at the page shown, on every
  // load-commit, so a <webview> moved in the DOM comes back there; React writing the same URL would load it twice.
  const [src, setSrc] = useState(url)
  const [address, setAddress] = useState(url ?? '')
  const [nav, setNav] = useState({ back: false, forward: false })
  const changed = useRef(onChange)
  changed.current = onChange
  const focused = useRef(onFocus)
  focused.current = onFocus
  const focusOnOpen = useRef(focus && !url)

  useEffect(() => {
    const el = view.current
    if (!el) return
    if (focusOnOpen.current) input.current?.focus()
    const navigated = (e: Event) => {
      const { url, isMainFrame } = e as Event & { url: string; isMainFrame?: boolean }
      if (isMainFrame === false) return
      setAddress(url)
      setNav({ back: el.canGoBack(), forward: el.canGoForward() })
      // Anything else couldn't load after a restart (main.ts lets only web pages load anyway).
      if (/^https?:\/\//.test(url)) changed.current({ url })
    }
    const titled = (e: Event) => changed.current({ title: (e as Event & { title: string }).title })
    const focus = () => focused.current()
    el.addEventListener('did-navigate', navigated)
    el.addEventListener('did-navigate-in-page', navigated)
    el.addEventListener('page-title-updated', titled)
    el.addEventListener('focus', focus)
    return () => {
      el.removeEventListener('did-navigate', navigated)
      el.removeEventListener('did-navigate-in-page', navigated)
      el.removeEventListener('page-title-updated', titled)
      el.removeEventListener('focus', focus)
    }
  }, [])

  function go(text: string) {
    if (!text.trim()) return
    const next = urlOf(text.trim())
    setAddress(next)
    // loadURL throws until the page is ready (first opened, or moved in the DOM), when a new src loads it instead; a
    // superseded navigation rejects, and the page shows where it ended up.
    try {
      view.current?.loadURL(next).catch(() => {})
    } catch {
      setSrc(next)
    }
  }

  return (
    <div className={s.browser}>
      <form
        className={s.bar}
        onSubmit={e => {
          e.preventDefault()
          go(address)
        }}
      >
        <button type="button" aria-label="Back" disabled={!nav.back} onClick={() => view.current?.goBack()}>
          <ArrowLeft />
        </button>
        <button type="button" aria-label="Forward" disabled={!nav.forward} onClick={() => view.current?.goForward()}>
          <ArrowRight />
        </button>
        <button type="button" aria-label="Reload" disabled={!src} onClick={() => view.current?.reload()}>
          <RotateCw />
        </button>
        <input
          ref={input}
          aria-label="Address"
          placeholder="Search or enter an address"
          spellCheck={false}
          value={address}
          onChange={e => setAddress(e.target.value)}
        />
      </form>
      <webview ref={view} className={s.page} src={src} />
      {covered && <div className={s.page} />}
    </div>
  )
}
