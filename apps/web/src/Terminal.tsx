import type { AccountCommand } from '@machinefish/protocol'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import { Terminal as XTerm } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { useEffect, useRef, useState } from 'react'
import { hub } from './hub'
import { LinkPicker } from './LinkPicker'
import s from './Terminal.module.css'

// xterm needs concrete values, so read them from the design tokens.
const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()
const themeFromTokens = () => ({
  background: token('--raised'),
  foreground: token('--text'),
  cursor: token('--text'),
  selectionBackground: token('--hover'),
})
// Bare when safe, else single-quoted, like the paths other terminals type for dropped files.
const shellQuote = (path: string) => (/^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replaceAll("'", `'\\''`)}'`)

type Props = { machineId: string; shellKey: string; cwd?: string; command?: AccountCommand; focus?: boolean }
// Terminals whose command (a sign-in or sign-out) was started: a block mounted again, as when switching back to the
// workspace, reattaches instead of running it a second time.
const started = new Set<string>()

/** A shell on `machineId` (or `command` in place of one), named by `shellKey`: it survives reloads and hub restarts
 * until killed with that key. `focus`: it takes the keyboard as it opens. */
export function Terminal({ machineId, shellKey, cwd, command, focus }: Props) {
  const el = useRef<HTMLDivElement>(null)
  const term = useRef<XTerm>(null)
  // Only as it opens: after a reload every terminal opens at once, and only the focused block's may take the keyboard.
  const focusOnOpen = useRef(focus)
  const [link, setLink] = useState<string>()
  const [dropping, setDropping] = useState(false)
  // Only the desktop app can tell a dropped file's path; a browser keeps its default.
  const pathForFile = window.machinefish?.pathForFile

  useEffect(() => {
    const xterm = new XTerm({
      fontFamily: token('--font-mono'),
      fontSize: Number.parseInt(token('--text-sm'), 10),
      theme: themeFromTokens(),
    })
    const fit = new FitAddon()
    xterm.loadAddon(fit)
    // A plain click only places the cursor; Cmd/Ctrl+click asks which browser to open the link in.
    xterm.loadAddon(new WebLinksAddon((e, uri) => (e.metaKey || e.ctrlKey) && setLink(uri)))
    xterm.open(el.current as HTMLDivElement)
    // Drawn on the GPU so heavy output stays smooth; without WebGL, or once its context is lost, xterm uses the DOM.
    try {
      const webgl = new WebglAddon()
      webgl.onContextLoss(() => webgl.dispose())
      xterm.loadAddon(webgl)
    } catch {}
    term.current = xterm
    fit.fit()

    const ref = crypto.randomUUID()
    const encoder = new TextEncoder()
    let stream = 0
    // Lost: the hub or the machine went away, so reattach (the agent replays the scrollback) once it's back.
    let lost = false
    // The command starts once; reattaching must not start it again if it ended while the connection was gone.
    let run = started.has(shellKey) ? undefined : command
    if (command) started.add(shellKey)
    const open = () => {
      stream = 0
      hub.send({ t: 'term.open', ref, machineId, key: shellKey, cwd, command: run, cols: xterm.cols, rows: xterm.rows })
      run = undefined
    }
    const reattach = () => {
      lost = false
      xterm.reset()
      open()
    }
    const offMsg = hub.on(msg => {
      if (msg.t === 'term.opened' && msg.ref === ref) stream = msg.stream
      else if (msg.t === 'term.exit' && msg.stream === stream) {
        stream = 0
        if (msg.lost) lost = true
        else xterm.write('\r\n[process exited]\r\n')
      } else if (msg.t === 'snapshot') {
        // A snapshot after the shell was open means the hub connection was replaced.
        if (stream) lost = true
        if (lost && msg.machines.some(m => m.id === machineId && m.online)) reattach()
      } else if (msg.t === 'machine' && lost && msg.machine.id === machineId && msg.machine.online) reattach()
    })
    const offBytes = hub.onBytes((id, data) => id === stream && xterm.write(data))
    const input = xterm.onData(d => stream && hub.sendBytes(stream, encoder.encode(d)))
    const resize = new ResizeObserver(() => {
      fit.fit()
      if (stream) hub.send({ t: 'term.resize', stream, cols: xterm.cols, rows: xterm.rows })
    })
    resize.observe(el.current as HTMLDivElement)
    const retheme = new MutationObserver(() => {
      xterm.options.theme = themeFromTokens()
    })
    retheme.observe(document.documentElement, { attributeFilter: ['data-theme'] })
    open()
    if (focusOnOpen.current) xterm.focus()

    return () => {
      // Detach only: the shell keeps running for the next mount (closing the block kills it).
      if (stream) hub.send({ t: 'term.close', stream })
      resize.disconnect()
      retheme.disconnect()
      input.dispose()
      offBytes()
      offMsg()
      xterm.dispose()
    }
  }, [machineId, shellKey, cwd, command])

  return (
    <>
      {/* A terminal takes every key itself, and files can be dropped on it. */}
      <div
        ref={el}
        role="application"
        className={dropping ? `${s.terminal} ${s.dropping}` : s.terminal}
        onDragOver={e => {
          if (!pathForFile || !e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          setDropping(true)
        }}
        onDragLeave={e => e.currentTarget.contains(e.relatedTarget as Node) || setDropping(false)}
        onDrop={e => {
          e.preventDefault()
          setDropping(false)
          const paths = [...e.dataTransfer.files].map(f => pathForFile?.(f) ?? '').filter(Boolean)
          // Pasted, as other terminals do, so Claude Code attaches dropped images.
          if (paths.length) term.current?.paste(`${paths.map(shellQuote).join(' ')} `)
        }}
      />
      {link && <LinkPicker url={link} onClose={() => setLink(undefined)} />}
    </>
  )
}
