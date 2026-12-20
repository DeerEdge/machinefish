import { ArrowLeft, ArrowRight, Plus, RotateCw, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import s from './Browser.module.css'
import { MAC } from './Search'

/** The parts of Electron's <webview> element this uses; main.ts takes the app's preload and powers away from it. */
type WebView = HTMLWebViewElement & {
  loadURL(url: string): Promise<void>
  goBack(): void
  goForward(): void
  reload(): void
  canGoBack(): boolean
  canGoForward(): boolean
  getWebContentsId(): number
}

/** Where the address bar's text goes: a web address as typed, a bare host over HTTPS (over HTTP for a dev server on
 * this computer, which rarely has TLS), anything else a search. */
function urlOf(text: string) {
  if (/^https?:\/\//i.test(text)) return text
  if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(text)) return `http://${text}`
  if (/^[^\s/]+\.\S+$/.test(text)) return `https://${text}`
  return `https://www.google.com/search?q=${encodeURIComponent(text)}`
}

/** `src` changes only when loadURL can't be used (see go): Electron itself keeps the attribute at the page shown, on
 * every load-commit, so a <webview> moved in the DOM comes back there; React writing the same URL would load it twice.
 * `address`: the page shown. `url`: the last web page, which is what's saved, as anything else couldn't load after a
 * restart (main.ts lets only web pages load anyway). */
type Tab = {
  key: string
  src?: string
  address: string
  url: string
  title?: string
  back?: boolean
  forward?: boolean
}
type Tabs = { tabs: Tab[]; active: string }
const PAGE_TABS = 20

const newTab = (url = ''): Tab => ({ key: crypto.randomUUID(), src: url || undefined, address: url, url })
const adding =
  (url?: string, background?: boolean) =>
  ({ tabs, active }: Tabs): Tabs => {
    const tab = newTab(url)
    return { tabs: [...tabs, tab], active: background ? active : tab.key }
  }
// The block stays when its last tab closes, with an empty one; a closed tab shown gives way to its neighbour.
const closing =
  (key: string) =>
  ({ tabs, active }: Tabs): Tabs => {
    const at = tabs.findIndex(t => t.key === key)
    const rest = tabs.filter(t => t.key !== key)
    if (!rest.length) return adding()({ tabs: rest, active })
    return { tabs: rest, active: active === key ? rest[Math.min(at, rest.length - 1)].key : active }
  }
const shortcut = (e: KeyboardEvent) =>
  (MAC ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey && ['t', 'w'].includes(e.key.toLowerCase())

type PageProps = {
  tab: Tab
  shown: boolean
  views: Map<string, WebView>
  onChange: (fields: Partial<Tab>) => void
  onFocus: () => void
}

/** One tab's page, hidden rather than unmounted while another tab is shown, so it keeps its state. */
function Page({ tab: { key, src }, shown, views, onChange, onFocus }: PageProps) {
  const view = useRef<WebView>(null)
  const changed = useRef(onChange)
  changed.current = onChange
  const focused = useRef(onFocus)
  focused.current = onFocus

  useEffect(() => {
    const el = view.current
    if (!el) return
    views.set(key, el)
    const navigated = (e: Event) => {
      const { url, isMainFrame } = e as Event & { url: string; isMainFrame?: boolean }
      if (isMainFrame === false) return
      changed.current({
        address: url,
        back: el.canGoBack(),
        forward: el.canGoForward(),
        ...(/^https?:\/\//.test(url) && { url }),
      })
    }
    const titled = (e: Event) => changed.current({ title: (e as Event & { title: string }).title })
    const focus = () => focused.current()
    el.addEventListener('did-navigate', navigated)
    el.addEventListener('did-navigate-in-page', navigated)
    el.addEventListener('page-title-updated', titled)
    el.addEventListener('focus', focus)
    return () => {
      views.delete(key)
      el.removeEventListener('did-navigate', navigated)
      el.removeEventListener('did-navigate-in-page', navigated)
      el.removeEventListener('page-title-updated', titled)
      el.removeEventListener('focus', focus)
    }
  }, [key, views])

  return <webview ref={view} className={shown ? s.page : `${s.page} ${s.hidden}`} src={src} />
}

type Props = {
  /** The pages its tabs show ('' for none), and which is shown. */
  tabs: string[]
  tab: number
  /** The shown page's title, until it names itself. */
  title?: string
  /** It takes the keyboard as it opens, when it has no page yet. */
  focus?: boolean
  /** Its tabs' pages, the one shown, and that one's title, as they change. */
  onChange: (fields: { tabs: string[]; tab: number; title?: string }) => void
  /** The page was clicked or tabbed into, which the block around it can't see. */
  onFocus: () => void
  /** A block is being dragged: the page is covered so the drop lands on the block, not in the page. */
  covered: boolean
}

/** Tabbed web pages with back, forward, reload and an address bar, Wave-style. */
export function Browser({ tabs: pages, tab, title, focus, onChange, onFocus, covered }: Props) {
  const [{ tabs, active }, setTabs] = useState(() => {
    const tabs = pages.map(newTab)
    const shown = tabs[tab] ?? tabs[0]
    shown.title = title
    return { tabs, active: shown.key }
  })
  const shown = tabs.find(t => t.key === active) ?? tabs[0]
  // What's typed in the address bar, until it's entered; the tab's page shows otherwise.
  const [typed, setTyped] = useState<{ tab: string; text: string }>()
  const views = useRef(new Map<string, WebView>()).current
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const changed = useRef(onChange)
  changed.current = onChange
  const focusOnOpen = useRef(focus && !shown.url)
  const set = (key: string, fields: Partial<Tab>) =>
    setTabs(s => ({ ...s, tabs: s.tabs.map(t => (t.key === key ? { ...t, ...fields } : t)) }))

  useEffect(
    () => changed.current({ tabs: tabs.map(t => t.url), tab: tabs.indexOf(shown), title: shown.title }),
    [tabs, shown],
  )

  useEffect(() => {
    if (focusOnOpen.current) input.current?.focus()
    const newEmpty = () => {
      setTabs(adding())
      input.current?.focus()
    }
    // A page's id changes as its <webview> is moved in the DOM (and it has none before it's ready), so it's looked up
    // when the page asks.
    const owner = (page: number) =>
      [...views].find(([, el]) => {
        try {
          return el.getWebContentsId() === page
        } catch {
          return false
        }
      })?.[0]
    const offOpen = window.machinefish?.onBrowserOpen((page, url, background) => {
      // A page opening windows in a loop stops adding tabs at a limit; the + still adds them.
      if (owner(page)) setTabs(s => (s.tabs.length < PAGE_TABS ? adding(url, background)(s) : s))
    })
    const offKey = window.machinefish?.onBrowserKey((page, key) => {
      const tab = owner(page)
      if (tab && key === 't') newEmpty()
      else if (tab) setTabs(closing(tab))
    })
    // Keys pressed in its pages come through main.ts (above); these, in its address bar and buttons, are taken from
    // the menu too, whose Cmd/Ctrl+W would close the window.
    const onKey = (e: KeyboardEvent) => {
      if (!shortcut(e)) return
      e.preventDefault()
      if (e.key.toLowerCase() === 't') newEmpty()
      else setTabs(s => closing(s.active)(s))
    }
    const el = root.current
    el?.addEventListener('keydown', onKey)
    return () => {
      offOpen?.()
      offKey?.()
      el?.removeEventListener('keydown', onKey)
    }
  }, [views])

  const view = () => views.get(shown.key)
  function go(text: string) {
    if (!text.trim()) return
    const next = urlOf(text.trim())
    setTyped(undefined)
    set(shown.key, { address: next })
    // loadURL throws until the page is ready (first opened, or moved in the DOM), when a new src loads it instead; a
    // superseded navigation rejects, and the page shows where it ended up.
    try {
      view()
        ?.loadURL(next)
        .catch(() => {})
    } catch {
      set(shown.key, { src: next })
    }
  }

  const address = typed?.tab === shown.key ? typed.text : shown.address
  return (
    <div ref={root} className={s.browser}>
      <div className={s.tabs}>
        {tabs.map(t => (
          <div key={t.key} className={s.tab}>
            <button
              type="button"
              className={s.name}
              aria-current={t === shown}
              onClick={() => setTabs(s => ({ ...s, active: t.key }))}
              onAuxClick={e => e.button === 1 && setTabs(closing(t.key))}
            >
              {t.title || URL.parse(t.address)?.host || 'New tab'}
            </button>
            <button type="button" aria-label="Close tab" onClick={() => setTabs(closing(t.key))}>
              <X />
            </button>
          </div>
        ))}
        <button
          type="button"
          aria-label="New tab"
          onClick={() => {
            setTabs(adding())
            input.current?.focus()
          }}
        >
          <Plus />
        </button>
      </div>
      <form
        className={s.bar}
        onSubmit={e => {
          e.preventDefault()
          go(address)
        }}
      >
        <button type="button" aria-label="Back" disabled={!shown.back} onClick={() => view()?.goBack()}>
          <ArrowLeft />
        </button>
        <button type="button" aria-label="Forward" disabled={!shown.forward} onClick={() => view()?.goForward()}>
          <ArrowRight />
        </button>
        <button type="button" aria-label="Reload" disabled={!shown.src} onClick={() => view()?.reload()}>
          <RotateCw />
        </button>
        <input
          ref={input}
          aria-label="Address"
          placeholder="Search or enter an address"
          spellCheck={false}
          value={address}
          onChange={e => setTyped({ tab: shown.key, text: e.target.value })}
        />
      </form>
      {tabs.map(t => (
        <Page
          key={t.key}
          tab={t}
          shown={t === shown}
          views={views}
          onChange={fields => set(t.key, fields)}
          onFocus={onFocus}
        />
      ))}
      {covered && <div className={s.page} />}
    </div>
  )
}
