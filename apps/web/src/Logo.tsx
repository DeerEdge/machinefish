import s from './Logo.module.css'

// Pixel-art fish, one character per pixel; each letter is a palette entry styled in Logo.module.css.
const FISH = [
  '..............ooooo.............',
  '............oofffffoo...........',
  '...........offfffffffo..........',
  '.........ooodddbbbbbbbooo.......',
  'oooo...oodbbbbbbbbbbbbbbbboo....',
  'offfo.odbbhhhhhhbbbbbbbbbbbbo...',
  '.offfodbbhhbbbbbbbbbbbbdbwwwbo..',
  '..offodbbbbbbbbbbbbbbbbdbwoowbo.',
  '..offfdbbbbbbbbbbbbbbbbdbbwwbbbo',
  '..offfdbbbbbbbbbbbbbbbbdbbbbbooo',
  '.offodlllllllllllllllldbbbbbbbo.',
  'offfo.odllllllllllllllllbbbbbo..',
  'oooo...oodlllllllllllllllbboo...',
  '.........ooodlllfffllllooo......',
  '............ooofffffooo.........',
  '...............ooooo............',
]

// One path per color keeps the SVG to a handful of nodes.
const paths = new Map<string, string>()
FISH.forEach((row, y) => {
  ;[...row].forEach((c, x) => {
    if (c !== '.') paths.set(c, `${paths.get(c) ?? ''}M${x} ${y}h1v1h-1z`)
  })
})

export function Logo() {
  return (
    <svg
      className={s.logo}
      // Intrinsic size gives the CSS height the right width; one unit per pixel.
      width={FISH[0].length}
      height={FISH.length}
      viewBox={`0 0 ${FISH[0].length} ${FISH.length}`}
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      {[...paths].map(([c, d]) => (
        <path key={c} className={s[c]} d={d} />
      ))}
    </svg>
  )
}
