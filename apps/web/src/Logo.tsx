import s from './Logo.module.css'

// Pixel-art fish, one character per pixel, in two frames that differ only in the tail; each letter is a palette
// entry styled in Logo.module.css.
const FRAMES = {
  up: [
    '..................',
    '.........oo.......',
    '........offo......',
    'oo.....ooobbooo...',
    'ofo...ohhhbbbbbo..',
    'off...ohbbbbbbbbo.',
    'offo.obbbbbbwwwbo.',
    '.offoobbbbbbwoowo.',
    '.offfobbbbbbwoobo.',
    'offffobbbbbbbbbbo.',
    'offfoollllllppllo.',
    'ofoo.ollffllllllo.',
    'oo....ollflllllo..',
    '.......oolllllo...',
    '.........ooooo....',
    '..................',
  ],
  down: [
    '..................',
    '.........oo.......',
    '........offo......',
    '.......ooobbooo...',
    '......ohhhbbbbbo..',
    'oo....ohbbbbbbbbo.',
    'ofoo.obbbbbbwwwbo.',
    'offfoobbbbbbwoowo.',
    'offffobbbbbbwoobo.',
    '.offfobbbbbbbbbbo.',
    '.offoollllllppllo.',
    'offo.ollffllllllo.',
    'off...ollflllllo..',
    'ofo....oolllllo...',
    'oo.......ooooo....',
    '..................',
  ],
}

// One path per color keeps each frame to a handful of nodes.
function paths(rows: string[]) {
  const d = new Map<string, string>()
  rows.forEach((row, y) => {
    ;[...row].forEach((c, x) => {
      if (c !== '.') d.set(c, `${d.get(c) ?? ''}M${x} ${y}h1v1h-1z`)
    })
  })
  return [...d]
}
const frames = Object.entries(FRAMES).map(([name, rows]) => [name, paths(rows)] as const)

export function Logo() {
  return (
    <svg
      className={s.logo}
      // Intrinsic size gives the CSS height the right width; one unit per pixel.
      width={FRAMES.up[0].length}
      height={FRAMES.up.length}
      viewBox={`0 0 ${FRAMES.up[0].length} ${FRAMES.up.length}`}
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      {frames.map(([name, colors]) => (
        <g key={name} className={s.frame}>
          {colors.map(([c, d]) => (
            <path key={c} className={s[c]} d={d} />
          ))}
        </g>
      ))}
    </svg>
  )
}
