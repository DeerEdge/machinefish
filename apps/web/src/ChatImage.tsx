import { Check, CircleAlert, Copy, Download, X } from 'lucide-react'
import { createContext, type ReactNode, type SyntheticEvent, useContext, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import s from './ChatImage.module.css'
import { type Connection, Hub } from './hub'

/** An image a chat shows: base64 `data` it already has, or a `path` it asks the hub for (see the `image` request). */
export type Picture = { name: string; data?: string; path?: string; sent?: boolean }

export const IMAGE_FILE = /\.(png|jpe?g|gif|webp)$/i
const typeOf = (name: string) => `image/${(IMAGE_FILE.exec(name)?.[1] ?? 'png').toLowerCase().replace('jpg', 'jpeg')}`
const baseName = (file: string) => file.split('/').at(-1) ?? file

/** The task whose chat is showing: the one its images belong to. */
export const ChatTask = createContext('')

/** The images a tool's result carries, such as a screenshot or an image it read, named after its file if any; else a
 * screenshot it saved and links to, as a browser's tool does when given a file name, if that's in the worktree. */
export function picturesOf(content: unknown, file: unknown): Picture[] {
  if (!Array.isArray(content)) return []
  const named = typeof file === 'string' && IMAGE_FILE.test(file) && baseName(file)
  const carried = content.flatMap(part => {
    const ext = /^image\/(png|jpeg|gif|webp)$/.exec(part?.source?.media_type)?.[1]
    const ok = ext && part.type === 'image' && part.source.type === 'base64' && typeof part.source.data === 'string'
    return ok ? [{ name: named || `image.${ext}`, data: part.source.data }] : []
  })
  const saved = content.flatMap(part => [...String(part?.text).matchAll(/\[Screenshot[^\]]*\]\(([^)\s]+)\)/g)])
  return carried.length ? carried : saved.map(m => atPath(m[1])).filter(p => IMAGE_FILE.test(p.name))
}

/** An image file in the task's worktree or images folder, named for downloading. */
export const atPath = (path: string): Picture => ({ name: baseName(path), path })

/** Image files a reply names in code spans, such as a screenshot it saved, unless it shows them as markdown images
 * already; those that aren't there show nothing. */
export function mentioned(text: string): Picture[] {
  const shown = new Set([...text.matchAll(/!\[[^\]]*\]\(([^)\s]+)/g)].map(m => m[1]))
  const named = new Set([...text.matchAll(/`([^`\s]+\.(?:png|jpe?g|gif|webp))`/gi)].map(m => m[1]))
  return [...named].filter(path => !shown.has(path)).map(atPath)
}

// Asked for each time a thumbnail appears, since an agent may rewrite a file; one that gets no answer (its machine
// or the hub went away meanwhile) shows nothing.
const ask = (hub: Connection, id: string, path: string, sent?: boolean) =>
  new Promise<string | undefined>(resolve => {
    const off = hub.on(msg => {
      if (msg.t === 'image' && msg.id === id && msg.path === path && msg.sent === sent) done(msg.data)
    })
    const timer = setTimeout(done, 30_000)
    function done(data?: string) {
      off()
      clearTimeout(timer)
      resolve(data)
    }
    if (!hub.send({ t: 'image', id, path, sent })) done()
  })

/** A blob URL for the picture once it's here, revoked with the component: a data URL that large wouldn't download. */
function useUrl({ name, data, path, sent }: Picture) {
  const task = useContext(ChatTask)
  const hub = useContext(Hub)
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    let live = true
    let made = ''
    const show = async () => {
      const base64 = data ?? (await ask(hub, task, path ?? '', sent))
      if (!base64) return
      const blob = await (await fetch(`data:${typeOf(name)};base64,${base64}`)).blob()
      if (!live) return
      made = URL.createObjectURL(blob)
      setUrl(made)
    }
    show().catch(() => {})
    return () => {
      live = false
      URL.revokeObjectURL(made)
    }
  }, [hub, task, name, data, path, sent])
  return url
}

/** The image as PNG, the one type every clipboard takes. */
async function png(url: string) {
  const image = await createImageBitmap(await (await fetch(url)).blob())
  const canvas = new OffscreenCanvas(image.width, image.height)
  canvas.getContext('2d')?.drawImage(image, 0, 0)
  return canvas.convertToBlob()
}

// Only in a secure context: not on a hub opened over plain http from another computer.
const canCopy = typeof ClipboardItem !== 'undefined' && !!navigator.clipboard?.write

/** Copy and Download buttons. */
function Save({ name, url }: { name: string; url: string }) {
  const [copied, setCopied] = useState<boolean>()
  const show = (ok: boolean) => {
    setCopied(ok)
    setTimeout(() => setCopied(undefined), 1500)
  }
  const copy = () =>
    navigator.clipboard.write([new ClipboardItem({ 'image/png': png(url) })]).then(
      () => show(true),
      () => show(false),
    )
  const label = copied ? 'Copied' : copied === false ? "Couldn't copy" : `Copy ${name}`
  return (
    <span className={s.actions}>
      {canCopy && (
        <button type="button" className={s.save} aria-label={label} title={label} onClick={copy}>
          {copied ? <Check /> : copied === false ? <CircleAlert /> : <Copy />}
        </button>
      )}
      <a className={s.save} href={url} download={name} aria-label={`Download ${name}`} title={`Download ${name}`}>
        <Download />
      </a>
    </span>
  )
}

function Viewer({ name, url, onClose }: { name: string; url: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  // In the body, not by the thumbnail: a paragraph of the reply can't hold a dialog.
  return createPortal(
    <dialog ref={dialog} className={s.viewer} aria-label={name} closedby="any" onClose={onClose}>
      <header>
        <span>{name}</span>
        <Save name={name} url={url} />
        <button type="button" aria-label="Close" title="Close (Esc)" onClick={() => dialog.current?.close()}>
          <X />
        </button>
      </header>
      <img src={url} alt={name} />
    </dialog>,
    document.body,
  )
}

/** A thumbnail that opens the image full size, and downloads it; nothing until the image is here. */
export function Thumb({ picture }: { picture: Picture }) {
  const url = useUrl(picture)
  const [open, setOpen] = useState(false)
  if (!url) return null
  const { name } = picture
  return (
    <span className={s.thumb}>
      <button type="button" className={s.open} aria-label={`View ${name}`} title={name} onClick={() => setOpen(true)}>
        <img src={url} alt={name} onLoad={fit} onError={fit} />
      </button>
      <Save name={name} url={url} />
      {open && <Viewer name={name} url={url} onClose={() => setOpen(false)} />}
    </span>
  )
}

/** Images in rows of even height, each as wide as its shape asks, so none is squashed; one alone is centered and
 * larger. */
export const Gallery = ({ children }: { children: ReactNode }) => (
  <div className={s.gallery} data-gallery>
    {children}
  </div>
)
/** Tells a gallery an image's shape once it has loaded, or (failing) leaves it out so the rest close up. */
export function fit(e: SyntheticEvent<HTMLImageElement>) {
  const img = e.currentTarget
  const item = img.closest<HTMLElement>('[data-gallery] > *')
  if (!item) return
  item.hidden = !img.naturalWidth
  item.style.setProperty('--ratio', String(img.naturalWidth / img.naturalHeight))
}

/** The user's attachments as thumbnails at the end, like their messages; an agent's images as a gallery. */
export function Pictures({ list, mine }: { list: Picture[]; mine?: boolean }) {
  const thumbs = list.map(p => <Thumb key={p.path ?? p.data} picture={p} />)
  return mine ? <div className={`${s.row} ${s.mine}`}>{thumbs}</div> : list.length > 0 && <Gallery>{thumbs}</Gallery>
}
