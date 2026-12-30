// A pixel-art sea on a coarse grid: the surface and its light, a reef with computers on it, and the fish that live
// there. Scrolling sinks to the seabed.
const canvas = document.querySelector('#water')
const ctx = canvas.getContext('2d', { alpha: false })
const still = matchMedia('(prefers-reduced-motion: reduce)')

const hex = c => [1, 3, 5].map(i => Number.parseInt(c.slice(i, i + 2), 16))
// Water from the surface down, one step at a time.
const WATER = '#d8f7ea #a3e4da #6fcdca #46b3ba #2c98a8 #1f8097 #196a85 #155773 #114661 #0d374f #0a2b40 #082133 #061927'
  .split(' ')
  .map(hex)
const ROCK = ['#071c2b', '#0b2a3c', '#113c50', '#1b5567', '#2f7a85', '#5aa8a6']
const FAR = ['#13506a', '#0f4058']
const CORAL = [
  ['#a83f63', '#e8688a', '#ffa9bd'],
  ['#b0592c', '#f08a45', '#ffc08a'],
  ['#5b4a9c', '#8d78d6', '#c3b4f5'],
]
const KELP = ['#0f4a45', '#1c6e5c', '#3b9a72']
// The order pixels change in as one color gives way to the next.
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(n => (n + 0.5) / 16)

let seed = 7
const random = () => {
  seed = (seed * 16807) % 2147483647
  return seed / 2147483647
}
const between = (a, b) => a + random() * (b - a)
const sheet = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d')
const box = (c, color, x, y, w = 1, h = 1) => {
  c.fillStyle = color
  c.fillRect(Math.round(x), Math.round(y), w, h)
}

/** A sprite of letters, each a color; mirrored to face left. */
function sprite(rows, colors, left) {
  const c = sheet(rows[0].length, rows.length)
  for (const [y, row] of rows.entries())
    for (const [x, k] of [...row].entries()) if (colors[k]) box(c, colors[k], left ? row.length - 1 - x : x, y)
  return c.canvas
}
// machinefish itself, as in fish.svg.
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
  n: '#1f2d4d',
  o: '#ff9b54',
  b: '#4f9cf0',
  l: '#b3dcff',
  p: '#d9f0ff',
  w: '#ffffff',
  k: '#ff8fab',
}
const SMALL = ['a..bb..', 'aabbbb.', '.abbbwb', 'aabbbb.', 'a..bb..']
const big = [false, true].map(left => sprite(FISH, INK, left))
const small = [
  { a: '#e8894a', b: '#ffc06b', w: '#1f2d4d' },
  { a: '#2f8f9c', b: '#8fe0d6', w: '#1f2d4d' },
].map(colors => [false, true].map(left => sprite(SMALL, colors, left)))

/** A boulder lit from the top left, its shades dithered into each other. */
function boulder(c, cx, cy, rx, ry) {
  for (let y = -ry; y <= ry; y++)
    for (let x = -rx; x <= rx; x++) {
      const d = (x / rx) ** 2 + (y / ry) ** 2
      if (d > 1) continue
      const light = 2.6 - (y / ry) * 2 - (x / rx) * 0.9 - d * 0.9
      const at = BAYER[((cy + y) & 3) * 4 + ((cx + x) & 3)]
      box(c, ROCK[Math.max(0, Math.min(5, Math.floor(light + (at - 0.5) * 0.45)))], cx + x, cy + y)
    }
}
/** Coral branching up from a point. */
function coral(c, colors, x, y, length, lean = 0) {
  if (length < 2) return box(c, colors[2], x, y, 2, 2)
  for (let i = 0; i < length; i++) {
    box(c, colors[0], x + 1, y - i, 2)
    box(c, colors[1], x, y - i, 2)
    if (random() < 0.4) x += lean
  }
  const next = length * between(0.55, 0.75)
  coral(c, colors, x, y - length, next, -1)
  coral(c, colors, x, y - length, next, 1)
}
/** Round coral, like a brain's. */
function dome(c, colors, x, y, r) {
  for (let j = 0; j <= r; j++)
    for (let i = -r; i <= r; i++)
      if (i * i + j * j <= r * r)
        box(c, colors[(i + (j >> 1)) % 3 === 0 ? 0 : j > r * 0.6 && i < r * 0.3 ? 2 : 1], x + i, y - j)
}
// Computers settled on the reef, `at` their bottom left, with where each one's screen is.
const MACHINES = {
  desktop(c, x, y) {
    box(c, '#0b1d2b', x, y - 21, 26, 18)
    box(c, '#cfdcd3', x + 1, y - 20, 24, 16)
    box(c, '#93aba8', x + 1, y - 5, 24, 1)
    box(c, '#0b1d2b', x + 3, y - 18, 20, 12)
    box(c, '#93aba8', x + 9, y - 3, 8, 2)
    box(c, '#cfdcd3', x + 6, y - 1, 14, 1)
    return [x + 4, y - 17, 18, 10]
  },
  laptop(c, x, y) {
    box(c, '#0b1d2b', x + 2, y - 15, 22, 13)
    box(c, '#8fa3b5', x + 3, y - 14, 20, 11)
    box(c, '#0b1d2b', x + 4, y - 13, 18, 9)
    box(c, '#c3d0da', x, y - 2, 26, 1)
    box(c, '#6d8193', x, y - 1, 26, 1)
    return [x + 5, y - 12, 16, 7]
  },
  server(c, x, y) {
    box(c, '#0b1d2b', x, y - 30, 18, 30)
    for (let i = 0; i < 5; i++) {
      box(c, '#33495c', x + 1, y - 29 + i * 6, 16, 5)
      box(c, '#4d687c', x + 1, y - 29 + i * 6, 16, 1)
      for (let j = 0; j < 4; j++) box(c, '#0b1d2b', x + 8 + j * 2, y - 27 + i * 6, 1, 2)
    }
    return [x + 3, y - 27, 0, 0]
  },
}

let cols, rows, deep, image, far, reef, screens, kelp, fish, bubbles
/** Lays the sea out for the window: `deep` is how far scrolling sinks, all in the grid's pixels. */
function build() {
  const size = Math.max(2, Math.round(innerWidth / 480))
  cols = Math.ceil(innerWidth / size)
  rows = Math.ceil(innerHeight / size)
  deep = Math.round(rows * 0.8)
  Object.assign(canvas, { width: cols, height: rows })
  Object.assign(canvas.style, { width: `${cols * size}px`, height: `${rows * size}px` })
  image = ctx.createImageData(cols, rows)
  seed = 7
  const floor = rows + deep - 20

  // Ridges in the distance, which pass slower.
  far = FAR.map((color, i) => {
    const c = sheet(cols, rows)
    const [a, b] = [between(0, 9), between(0, 9)]
    for (let x = 0; x < cols; x++) {
      const peak = Math.sin(x / 47 + a) * 16 + Math.sin(x / 19 + b) * 7 + Math.sin(x / 7 + a) * 2
      const top = Math.round(rows * (0.3 + i * 0.16) + peak - (x / cols) * rows * 0.16)
      box(c, color, x, top, 1, rows)
      // Weeds along the top.
      if (x % 9 < 2) box(c, color, x, top - ((x * 7) % 11) - 3, 1, 14)
    }
    return c.canvas
  })

  // The reef: a cliff that climbs the right side, then the seabed.
  reef = sheet(cols, rows + deep)
  screens = []
  kelp = []
  const wide = cols > 300
  const slope = y =>
    cols * (wide ? 0.97 : 1.05) - ((y - rows * 0.62) / (floor - rows * 0.62)) * cols * (wide ? 0.36 : 0.3)
  for (let y = Math.round(rows * 0.66); y < floor + 10; y += 5)
    for (let x = cols + 8; x > slope(y); x -= between(9, 15))
      boulder(
        reef,
        Math.round(x),
        Math.round(y + between(-3, 3)),
        Math.round(between(9, 17)),
        Math.round(between(6, 11)),
      )
  for (let x = 0; x < cols; x++) {
    const top = floor + Math.round(Math.sin(x / 31) * 3 + Math.sin(x / 11) * 1.2)
    for (let y = top; y < rows + deep; y++) {
      const shade = 4.4 - (y - top) * 0.28 + (BAYER[(y & 3) * 4 + (x & 3)] - 0.5) * 1.1
      box(reef, ROCK[Math.max(1, Math.min(5, Math.floor(shade)))], x, y)
    }
  }
  const ledge = (x, y, w) => {
    for (let i = 0; i < w; i += 7) boulder(reef, Math.round(x + i), y + 6, 9, 6)
    box(reef, ROCK[5], x - 4, y, w + 6, 1)
    box(reef, ROCK[4], x - 6, y + 1, w + 10, 2)
  }
  const place = (kind, x, y) => screens.push({ kind, at: MACHINES[kind](reef, Math.round(x), Math.round(y)) })
  if (wide) {
    const y = Math.round(rows * 0.8)
    ledge(cols - 74, y, 80)
    coral(reef, CORAL[0], cols - 20, y, 9)
    place('desktop', cols - 62, y)
    dome(reef, CORAL[1], cols - 74, y, 5)
    kelp.push([cols - 30, y, 34], [cols - 6, y, 48])
    ledge(cols - 128, y + 58, 60)
    place('server', cols - 104, y + 58)
    coral(reef, CORAL[2], cols - 122, y + 58, 7)
    kelp.push([cols - 82, y + 58, 28])
  }
  for (let x = 10; x < cols - 20; x += between(26, 52)) {
    const kind = random()
    if (kind < 0.35) coral(reef, CORAL[Math.floor(between(0, 3))], x, floor + 2, between(5, 10))
    else if (kind < 0.55)
      dome(reef, CORAL[Math.floor(between(0, 3))], Math.round(x), floor + 3, Math.round(between(4, 8)))
    else if (kind < 0.75) boulder(reef, Math.round(x), floor + 2, Math.round(between(7, 13)), Math.round(between(5, 8)))
    for (let i = between(0, 4); i > 0; i--)
      kelp.push([Math.round(x + between(8, 22)), floor + 3, Math.round(between(18, 62))])
  }
  place('laptop', cols * 0.14, floor + 5)
  place('desktop', cols * 0.47, floor + 5)
  place('server', cols * 0.62, floor + 4)

  // Beside the words: right of them, or on a narrow screen under them.
  const swimmer = (art, x, y, speed) => {
    const beside = wide && y < rows
    const from = beside ? cols * 0.72 : -30
    const span = beside ? cols * 0.34 : cols + 60
    return { art, x: from + (x % span), y: wide ? y : Math.max(y, rows * 0.75), from, span, speed }
  }
  fish = [0.28, 0.5, 1.05, 1.32, 1.56].map((y, i) =>
    swimmer(big, between(0, cols), y * rows, between(7, 13) * (i % 2 ? -1 : 1)),
  )
  // Schools, whose fish keep their places in it.
  for (let n = 0; n < 6; n++) {
    const [x, y, speed] = [between(0, cols * 0.4), (0.2 + n * 0.27) * rows, between(9, 16) * (n % 2 ? 1 : -1)]
    for (let i = 0; i < 9; i++)
      fish.push({
        ...swimmer(small[n % 2], x, y, speed),
        dx: (i % 5) * 11 + between(0, 5),
        dy: (i >> 1) * 6 + between(0, 4),
      })
  }
  bubbles = Array.from({ length: 26 }, () => [
    between(0, cols),
    between(0, rows + deep),
    between(8, 20),
    random() < 0.3,
  ])
}

/** Draws the water: flat steps of color, with beams slanting one pixel over for every two down so their edges are even. */
function water(time, top) {
  const beams = new Float32Array(cols + rows)
  for (let i = 0; i < 9; i++) {
    const center = ((i * 0.137 + 0.12) % 1) * (cols + rows * 0.5) + Math.sin(time * 0.11 + i * 2.1) * 14
    const half = 5 + (i % 4) * 5 + Math.sin(time * 0.23 + i) * 3
    const power = 0.75 + 0.5 * Math.sin(time * 0.31 + i * 1.7)
    for (let x = Math.max(0, Math.round(center - half)); x < Math.min(beams.length, center + half); x++)
      beams[x] = Math.max(beams[x], power)
  }
  const { data } = image
  for (let y = 0, p = 0; y < rows; y++) {
    const depth = y + top
    const base = 4.2 + 7.8 * Math.min(1, depth / (rows + deep)) ** 0.72
    const fade = 1.9 * Math.max(0, 1 - depth / (rows * 1.25))
    for (let x = 0; x < cols; x++, p += 4) {
      const crest = 5 + Math.round(Math.sin(x / 13 + time * 0.9) * 1.6 + Math.sin(x / 5.3 - time * 1.3) * 0.9)
      const at = BAYER[(depth & 3) * 4 + (x & 3)]
      let step = base - beams[x + (y >> 1)] * fade
      // Above the crest is the light sky; under it, foam, then glints that drift with the waves.
      if (depth < crest) step = 1.2
      else if (depth === crest) step = 0
      else if (depth < crest + 3) step = 1.7
      else if (depth < 34 && Math.sin(x / 9 + depth * 1.9 + time * 0.7) * Math.sin(x / 23 - depth + time * 0.4) > 0.72)
        step -= 1.5
      // Only close to a step's end do its pixels mix with the next's, so most of the water is flat.
      const rgb = WATER[Math.max(0, Math.min(12, Math.floor(step + 0.5 + (at - 0.5) * 0.55)))]
      data[p] = rgb[0]
      data[p + 1] = rgb[1]
      data[p + 2] = rgb[2]
      data[p + 3] = 255
    }
  }
  ctx.putImageData(image, 0, 0)
}

function draw(time, top) {
  water(time, top)
  for (const [i, layer] of far.entries()) ctx.drawImage(layer, 0, Math.round(rows * 0.55 - top * (0.35 + i * 0.2)))
  // There and back, turning at each end.
  const swim = ({ art, x, y, from, span, speed, dx = 0, dy = 0 }) => {
    const at = (((x - from + speed * time) % (2 * span)) + 2 * span) % (2 * span)
    const left = at > span !== speed < 0
    const across = from + (at > span ? 2 * span - at : at) + dx
    ctx.drawImage(art[left ? 1 : 0], Math.round(across), Math.round(y + dy - top + Math.sin(time * 1.1 + dx) * 2))
  }
  for (const f of fish) if (f.art !== big) swim(f)
  ctx.drawImage(reef.canvas, 0, -top)
  for (const [x, y, height] of kelp)
    for (let i = 0; i < height; i++) {
      const sway = Math.round(Math.sin(time * 0.8 + i / 11 + x) * 3.2 * (i / height))
      box(ctx, KELP[1], x + sway, y - top - i, 2)
      if (i % 6 === 2) box(ctx, KELP[2], x + sway + 2, y - top - i, 3)
      if (i % 6 === 3) box(ctx, KELP[0], x + sway + 2, y - top - i, 2)
      if (i % 6 === 5) box(ctx, KELP[2], x + sway - 3, y - top - i, 3)
      if (i % 6 === 0) box(ctx, KELP[0], x + sway - 2, y - top - i, 2)
    }
  // Their screens fill with lines of work, and the server's lights blink.
  screens.forEach(({ kind, at: [x, y, w, h] }, n) => {
    if (kind === 'server') {
      for (let i = 0; i < 5; i++)
        box(ctx, Math.sin(time * (2 + i) + i * 9 + n) > -0.2 ? '#7ff2c0' : '#1c6e5c', x, y - top + i * 6, 2, 1)
      return
    }
    box(ctx, '#0a2e33', x, y - top, w, h)
    const typed = Math.floor(time * 9 + n * 31)
    const lines = h >> 1
    const scroll = Math.max(0, Math.floor(typed / w) - lines + 1)
    for (let i = 0; i < lines; i++) {
      const line = i + scroll
      const long = 5 + ((line * 7 + n * 3) % (w - 6))
      const shown = Math.min(long, typed - line * w)
      if (shown > 0) box(ctx, line % 4 ? '#7ff2c0' : '#ffc06b', x + 1, y - top + i * 2 + 1, shown)
    }
  })
  for (const f of fish) if (f.art === big) swim(f)
  for (const [x, y, speed, round] of bubbles) {
    const at = (((y - speed * time) % (rows + deep)) + rows + deep) % (rows + deep)
    if (at < 12) continue
    const [bx, by] = [Math.round(x + Math.sin(time * 1.5 + y) * 2), Math.round(at - top)]
    if (!round) box(ctx, '#a3e4da', bx, by)
    else
      for (const [i, j] of [
        [1, 0],
        [0, 1],
        [2, 1],
        [1, 2],
      ])
        box(ctx, '#a3e4da', bx + i, by + j)
  }
  canvas.classList.add('on')
}

const depth = () => {
  const page = document.documentElement.scrollHeight - innerHeight
  return Math.round(deep * Math.min(1, Math.max(0, scrollY / Math.max(1, page))))
}
let last = 0
let sunk
const tick = now => {
  if (still.matches) return
  requestAnimationFrame(tick)
  const top = depth()
  // About 30 frames a second, or each one while scrolling.
  if (now - last < 30 && top === sunk) return
  last = now
  sunk = top
  draw(40 + now / 1000, top)
}
const go = () => (still.matches ? draw(40, depth()) : requestAnimationFrame(tick))
build()
go()
still.addEventListener('change', go)
addEventListener('scroll', () => still.matches && draw(40, depth()))
addEventListener('resize', () => {
  build()
  if (still.matches) draw(40, depth())
})
