// The sea from below: a rippling surface seen through Snell's window, its light in shafts, and drifting specks.
// Scrolling sinks and looks down.
const fragment = `
precision highp float;
uniform vec2 size;
uniform float time, depth;

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * f * (f * (f * 6. - 15.) + 10.);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y);
}
// Sharp-crested waves from many directions, each dragging the next ones along.
float swell(vec2 p) {
  float h = 0., all = 0., weight = 1., pitch = 1., turn = .4;
  for (int i = 0; i < 12; i++) {
    vec2 way = vec2(sin(turn), cos(turn));
    float x = dot(way, p) * pitch + time * (.55 + .07 * float(i));
    float crest = exp(sin(x) - 1.);
    p -= way * crest * cos(x) * weight * .32;
    h += crest * weight;
    all += weight;
    weight *= .8;
    pitch *= 1.2;
    turn += 2.4;
  }
  return h / all;
}

void main() {
  vec2 uv = (gl_FragCoord.xy - .5 * size) / size.y;
  // A tall screen sees more of the surface, so it looks lower, keeping the words over darker water.
  float pitch = .56 - .95 * depth - .3 * step(size.x, size.y), c = cos(pitch), s = sin(pitch);
  vec3 ray = normalize(vec3(uv, 1.15));
  ray.yz = vec2(c * ray.y + s * ray.z, c * ray.z - s * ray.y);

  vec3 abyss = vec3(.004, .022, .034), deep = vec3(.008, .085, .115), mid = vec3(.03, .29, .33);
  vec3 water = mix(abyss, deep, smoothstep(-.55, .35, ray.y));
  water = mix(water, mid, smoothstep(.25, .95, ray.y) * .8);
  vec3 color = water;

  vec3 sun = normalize(vec3(.42, 1., .52));
  if (ray.y > .02) {
    float far = 1.3 / ray.y;
    vec2 p = ray.xz * far * 5.2 + 20.;
    float e = .03, h = swell(p), steep = 1.05 * exp(-far * .16);
    vec3 normal = normalize(vec3((h - swell(p + vec2(e, 0))) * steep, e, (h - swell(p + vec2(0, e))) * steep));
    vec3 above = refract(ray, -normal, 1.33);
    float through = smoothstep(0., .55, above.y);
    vec3 sky = mix(vec3(.05, .32, .36), vec3(.24, .6, .6), through);
    sky += vec3(1., .96, .84) * pow(max(dot(above, sun), 0.), 26.) * 2.6;
    vec3 under = mix(deep, mid, h * h * 1.6);
    color = mix(water, mix(under, sky, through), exp(-far * .42) * smoothstep(.02, .3, ray.y) * 1.25);
  }

  vec2 light = vec2(.36, .62 + depth * 1.1), v = uv - light;
  float angle = atan(v.x, -v.y), reach = length(v);
  float shafts = noise(vec2(angle * 9. + time * .05, time * .12)) * noise(vec2(angle * 23. - time * .08, 3. + time * .1));
  color += vec3(.32, .74, .7) * shafts * smoothstep(.0, .4, reach) * exp(-reach * 2.3) * .8 * (1. - depth * .55);

  for (int i = 0; i < 3; i++) {
    float scale = 7. + 6. * float(i);
    vec2 q = uv * scale + vec2(time * .07, -time * .05 + depth * scale * 1.4) + float(i) * 13.7;
    vec2 cell = floor(q), at = vec2(hash(cell), hash(cell + 9.1)) * .7 + .15;
    float speck = smoothstep(.05, .0, length(fract(q) - at)) * step(.86, hash(cell + 4.4));
    color += vec3(.5, .8, .78) * speck * (.2 - .04 * float(i));
  }

  color *= mix(.5, 1.05, smoothstep(-.6, .45, uv.y)) * (1. - .7 * dot(uv * vec2(.62, .9), uv * vec2(.62, .9)));
  color = color * (2.51 * color + .03) / (color * (2.43 * color + .59) + .14);
  gl_FragColor = vec4(pow(color, vec3(1. / 2.2)) + (hash(gl_FragCoord.xy + fract(time)) - .5) / 128., 1.);
}`

const canvas = document.querySelector('#water')
const gl = canvas.getContext('webgl', { antialias: false, powerPreference: 'low-power' })
const still = matchMedia('(prefers-reduced-motion: reduce)')

function start() {
  const program = gl.createProgram()
  const shaders = [
    [gl.VERTEX_SHADER, 'attribute vec2 at; void main() { gl_Position = vec4(at, 0, 1); }'],
    [gl.FRAGMENT_SHADER, fragment],
  ]
  for (const [type, source] of shaders) {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return // the page's own gradient stays
  gl.useProgram(program)
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
  const [size, time, depth] = ['size', 'time', 'depth'].map(name => gl.getUniformLocation(program, name))

  const draw = now => {
    // Water is soft, so fewer pixels than the screen has are plenty.
    const scale = Math.min(1, 1100 / Math.max(innerWidth, innerHeight))
    const width = Math.round(innerWidth * scale)
    const height = Math.round(innerHeight * scale)
    if (canvas.width !== width || canvas.height !== height) {
      Object.assign(canvas, { width, height })
      gl.viewport(0, 0, width, height)
    }
    gl.uniform2f(size, width, height)
    gl.uniform1f(time, 40 + now / 1000)
    gl.uniform1f(depth, Math.min(1, scrollY / innerHeight))
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    canvas.classList.add('on')
  }
  let last = 0
  const tick = now => {
    if (still.matches) return
    requestAnimationFrame(tick)
    if (now - last < 30) return // about 30 frames a second
    last = now
    draw(now)
  }
  const go = () => (still.matches ? draw(0) : requestAnimationFrame(tick))
  still.addEventListener('change', go)
  for (const type of ['resize', 'scroll']) addEventListener(type, () => still.matches && draw(0))
  go()
}
if (gl) start()
