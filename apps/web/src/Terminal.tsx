import { FitAddon } from '@xterm/addon-fit'
import { Terminal as XTerm } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { useEffect, useRef } from 'react'
import { hub } from './hub'
import s from './Terminal.module.css'

// xterm needs concrete values, so read them from the design tokens.
const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()
const themeFromTokens = () => ({
  background: token('--raised'),
  foreground: token('--text'),
  cursor: token('--text'),
  selectionBackground: token('--hover'),
})

export function Terminal({ machineId, cwd }: { machineId: string; cwd?: string }) {
  const el = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const xterm = new XTerm({
      fontFamily: token('--font-mono'),
      fontSize: Number.parseInt(token('--text-sm'), 10),
      theme: themeFromTokens(),
    })
    const fit = new FitAddon()
    xterm.loadAddon(fit)
    xterm.open(el.current as HTMLDivElement)
    fit.fit()

    const ref = crypto.randomUUID()
    const encoder = new TextEncoder()
    let stream = 0
    const offMsg = hub.on(msg => {
      if (msg.t === 'term.opened' && msg.ref === ref) stream = msg.stream
      else if (msg.t === 'term.exit' && msg.stream === stream) xterm.write('\r\n[process exited]\r\n')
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
    hub.send({ t: 'term.open', ref, machineId, cwd, cols: xterm.cols, rows: xterm.rows })
    xterm.focus()

    return () => {
      if (stream) hub.send({ t: 'term.close', stream })
      else {
        // Unmounted before the hub answered: close the shell as soon as it exists.
        const off = hub.on(msg => {
          if (msg.t !== 'term.opened' || msg.ref !== ref) return
          hub.send({ t: 'term.close', stream: msg.stream })
          off()
        })
      }
      resize.disconnect()
      retheme.disconnect()
      input.dispose()
      offBytes()
      offMsg()
      xterm.dispose()
    }
  }, [machineId, cwd])

  return <div ref={el} className={s.terminal} />
}
