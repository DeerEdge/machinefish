import { memo, useEffect, useRef } from 'react'
import s from './UsageBar.module.css'

// The website's sprites (site/water.js); each letter is a token, by which the canvas takes its colors.
const FISH = [
  '.........nn.......',
  '........noon......',
  'nn.....nnnbbnnn...',
  'non...nlllbbbbbn..',
  'noo...nlbbbbbbbbn.',
  'noon.nbbbbbbwwwbn.',
  '.noonnbbbbbbwnnwn.',
  '.nooonbbbbbbwnnbn.',
  'nooo.nbbbbbbbbbbn.',
  'nooonnppppppkkppn.',
  'nonn.nppooppppppn.',
  'nn....nppoppppppn.',
  '.......nnpppppn...',
  '.........nnnnn....',
]
const INK = {
  n: '--fish-outline',
  o: '--fish-fin',
  b: '--fish-body',
  l: '--fish-light',
  p: '--fish-belly',
  w: '--fish-eye',
  k: '--fish-blush',
}
const SMALL = ['a..bb..', 'aabbbb.', '.abbbwb', 'aabbbb.', 'a..bb..']
const SCHOOL = [
  { a: '--small-fish-1-tail', b: '--small-fish-1', w: '--fish-outline' },
  { a: '--small-fish-2-tail', b: '--small-fish-2', w: '--fish-outline' },
]
const WATER = ['--sea-1', '--sea-2', '--sea-3']
// The order pixels change in as one color gives way to the next.
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(n => (n + 0.5) / 16)

// ms a frame, a pixel swum in each: calm, or busy while agents run. Drawing costs little, but each frame has the
// browser compose the window again, so there are few.
const CALM = 1000
const BUSY = 250

const sheet = (width: number, height: number) =>
  Object.assign(document.createElement('canvas'), { width, height }).getContext('2d') as CanvasRenderingContext2D

/** machinefish swimming along the bar, each of the `running` agents a small fish following it. Its one timer draws
 * past React, and only while the window is in use. */
export const Sea = memo(({ running, water }: { running: number; water: boolean }) => {
  const canvas = useRef<HTMLCanvasElement>(null)
  const school = useRef(running)
  const redraw = useRef<() => void>(undefined)
  useEffect(() => {
    school.current = running
    redraw.current?.()
  }, [running])

  useEffect(() => {
    const el = canvas.current
    const ctx = el?.getContext('2d')
    if (!el || !ctx) return
    const still = matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0
    let timer: ReturnType<typeof setInterval> | undefined
    let color: (token: string) => string
    let sea: HTMLCanvasElement | undefined
    let big: HTMLCanvasElement[]
    let small: HTMLCanvasElement[][]

    const sprite = (rows: string[], ink: Record<string, string>) =>
      [false, true].map(left => {
        const c = sheet(rows[0].length, rows.length)
        for (const [y, row] of rows.entries())
          for (const [x, k] of [...row].entries()) {
            if (!ink[k]) continue
            c.fillStyle = color(ink[k])
            c.fillRect(left ? row.length - 1 - x : x, y, 1, 1)
          }
        return c.canvas
      })

    const draw = () => {
      if (!sea) return // not laid out yet
      const { width, height } = el
      ctx.clearRect(0, 0, width, height)
      if (water) {
        ctx.drawImage(sea, 0, 0)
        ctx.fillStyle = color('--sea-crest')
        for (let x = 0; x < width; x += 4)
          ctx.fillRect(x, 1 + Math.round(Math.sin(x / 13 + frame * 0.18) + Math.sin(x / 31 - frame * 0.1)), 4, 1)
        ctx.fillStyle = color('--sea-kelp')
        for (let x = 40; x < width; x += 170)
          for (const [dx, tall] of [
            [0, 13],
            [5, 8],
          ])
            for (let y = 0; y < tall; y++)
              ctx.fillRect(x + dx + Math.round(Math.sin(frame * 0.12 + y / 4 + x) * (y / tall) * 2), height - y, 2, 1)
      }
      ctx.fillStyle = color('--sea-bubble')
      for (let x = 90; x < width; x += 230) {
        const y = height - ((frame + x) % (height * 3))
        if (y > 4) ctx.fillRect(x + Math.round(Math.sin(y / 3)), y, 2, 2)
      }
      // There and back; each fish swims where the first one was `behind` pixels ago, so the school turns as one does.
      const swim = (art: HTMLCanvasElement[], behind: number, y: number) => {
        const span = Math.max(1, width - art[0].width)
        const at = (((width * 0.7 + frame - behind) % (2 * span)) + 2 * span) % (2 * span)
        const left = at > span
        ctx.drawImage(art[left ? 1 : 0], Math.round(left ? 2 * span - at : at), Math.round(y))
      }
      for (let i = 0; i < school.current; i++)
        swim(small[i % 2], 14 + i * 8, 11 + ((i * 7) % 15) - 5 + Math.sin(frame * 0.2 + i * 2))
      swim(big, 0, (height - FISH.length) / 2 + 1 + Math.sin(frame * 0.15))
    }

    const paint = () => {
      const { width, height } = el
      const style = getComputedStyle(el)
      const colors: Record<string, string> = {}
      color = token => {
        colors[token] ??= style.getPropertyValue(token)
        return colors[token]
      }
      big = sprite(FISH, INK)
      small = SCHOOL.map(ink => sprite(SMALL, ink))
      const c = sheet(width, height)
      for (let y = 3; y < height; y++)
        for (let x = 0; x < width; x++) {
          c.fillStyle = color(WATER[Math.min(2, Math.floor((y / height) * 2 + BAYER[(y & 3) * 4 + (x & 3)]))])
          c.fillRect(x, y, 1, 1)
        }
      sea = c.canvas
      draw()
    }
    const go = () => {
      clearInterval(timer)
      if (!still.matches && !document.hidden && document.hasFocus())
        timer = setInterval(
          () => {
            frame++
            draw()
          },
          school.current ? BUSY : CALM,
        )
    }
    redraw.current = () => {
      draw()
      go()
    }
    const theme = new MutationObserver(paint)
    theme.observe(document.documentElement, { attributeFilter: ['data-theme'] })
    const size = new ResizeObserver(() => {
      Object.assign(el, { width: el.clientWidth, height: el.clientHeight })
      if (el.width) paint()
    })
    size.observe(el)
    go()
    window.addEventListener('focus', go)
    window.addEventListener('blur', go)
    document.addEventListener('visibilitychange', go)
    still.addEventListener('change', go)
    return () => {
      clearInterval(timer)
      theme.disconnect()
      size.disconnect()
      window.removeEventListener('focus', go)
      window.removeEventListener('blur', go)
      document.removeEventListener('visibilitychange', go)
      still.removeEventListener('change', go)
      redraw.current = undefined
    }
  }, [water])
  return <canvas ref={canvas} className={s.sea} />
})
