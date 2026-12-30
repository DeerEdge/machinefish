import type { TerminalCommand } from '@machinefish/protocol'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import { Terminal as XTerm } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import d from './Dialog.module.css'
import { hub } from './hub'
import { LinkPicker } from './LinkPicker'
import { localUrl } from './local'
import s from './Terminal.module.css'
import { attach } from './useLayout'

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

type Props = {
  machineId: string
  shellKey: string
  cwd?: string
  command?: TerminalCommand
  focus?: boolean
  onScreen?: (text: string) => void
}
// Terminals whose command was started: a block mounted again, as when switching back to the
// workspace, reattaches instead of running it a second time.
const started = new Set<string>()

/** A shell on `machineId` (or `command` in place of one), named by `shellKey`: it survives reloads and hub restarts
 * until killed with that key. `focus`: it takes the keyboard as it opens; `onScreen` gets what it shows as that
 * changes. */
export function Terminal({ machineId, shellKey, cwd, command, focus, onScreen }: Props) {
  const el = useRef<HTMLDivElement>(null)
  const term = useRef<XTerm>(null)
  // Only as it opens: after a reload every terminal opens at once, and only the focused block's may take the keyboard.
  const focusOnOpen = useRef(focus)
  const [problem, setProblem] = useState<{ error?: string; unpushed?: string }>()
  const retry = useRef<() => void>(undefined)
  const [link, setLink] = useState<string>()
  const [dropping, setDropping] = useState(false)
  // Only the desktop app can tell a dropped file's path; a browser keeps its default.
  const pathForFile = window.machinefish?.pathForFile
  const drawn = useEffectEvent((xterm: XTerm) => {
    const { active } = xterm.buffer
    const line = (_: unknown, i: number) => active.getLine(active.baseY + i)?.translateToString(true)
    onScreen?.(Array.from({ length: xterm.rows }, line).join('\n'))
  })

  useEffect(() => {
    const xterm = new XTerm({
      fontFamily: token('--font-mono'),
      fontSize: Number.parseInt(token('--text-sm'), 10),
      theme: themeFromTokens(),
    })
    const fit = new FitAddon()
    xterm.loadAddon(fit)
    // A plain click only places the cursor; Cmd/Ctrl+click asks which browser to open the link in.
    xterm.loadAddon(
      new WebLinksAddon((e, uri) => {
        if (e.metaKey || e.ctrlKey) localUrl(uri, machineId).then(setLink, () => {})
      }),
    )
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
    let run = started.has(shellKey) ? attach(command) : command
    if (command) started.add(shellKey)
    const open = () => {
      stream = 0
      hub.send({ t: 'term.open', ref, machineId, key: shellKey, cwd, command: run, cols: xterm.cols, rows: xterm.rows })
      run = attach(command)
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
        else if (msg.error || msg.unpushed) {
          setProblem(msg)
          if (msg.unpushed) started.delete(shellKey)
          retry.current = () => {
            if (typeof command !== 'object') return
            started.add(shellKey)
            run = { ...command, confirmed: msg.unpushed }
            flushSync(() => setProblem(undefined))
            fit.fit()
            open()
            xterm.focus()
          }
        } else xterm.write('\r\n[process exited]\r\n')
      } else if (msg.t === 'snapshot') {
        // A snapshot after the shell was open means the hub connection was replaced.
        if (stream) lost = true
        if (lost && msg.machines.some(m => m.id === machineId && m.online)) reattach()
      } else if (msg.t === 'machine' && lost && msg.machine.id === machineId && msg.machine.online) reattach()
    })
    const offBytes = hub.onBytes((id, data) => id === stream && xterm.write(data, () => drawn(xterm)))
    const input = xterm.onData(d => stream && hub.sendBytes(stream, encoder.encode(d)))
    const resize = new ResizeObserver(() => {
      fit.fit()
      if (stream) hub.send({ t: 'term.resize', stream, cols: xterm.cols, rows: xterm.rows })
    })
    resize.observe(el.current as HTMLDivElement)
    const retheme = new MutationObserver(() => {
      xterm.options.theme = themeFromTokens()
    })
    retheme.observe(document.documentElement, { attributeFilter: ['data-theme', 'data-palette'] })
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
      {problem && (
        <div className={s.problem}>
          {problem.unpushed ? (
            <>
              <strong>Unpushed branch or commits</strong>
              <p>
                Your last fetch or push doesn’t show all of <code>{problem.unpushed}</code> on GitHub. The cloud clones
                the branch from origin. Push your changes first or continue without them.
              </p>
              <button type="button" className={d.primary} onClick={() => retry.current?.()}>
                Open anyway
              </button>
            </>
          ) : (
            problem.error
          )}
        </div>
      )}
      {/* A terminal takes every key itself, and files can be dropped on it. */}
      <div
        ref={el}
        hidden={!!problem}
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
