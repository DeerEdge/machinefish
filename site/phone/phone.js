// The page a paired phone keeps: finds its computer's address, which changes, and opens it. Nothing it keeps or reads
// leaves the phone but to that computer; ntfy.sh only holds the address, encrypted for this phone.
const KEY = 'machinefish.computers'
const HOST = /^[a-z0-9-]+\.trycloudflare\.com$/
// Safari forgets a site's storage after 7 days of use without a tap on it, so it asks for one before that.
const TAP_MS = 4 * 86_400_000

const $ = id => document.getElementById(id)
const utf8 = new TextEncoder()
const mac = async (key, text) => {
  const k = await crypto.subtle.importKey('raw', utf8.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, utf8.encode(text)))
}
const base64url = bytes =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
const fromBase64url = text =>
  Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))

const computers = () => {
  try {
    return JSON.parse(localStorage.getItem(KEY)) ?? []
  } catch {
    return []
  }
}
const keep = list => localStorage.setItem(KEY, JSON.stringify(list))

/** Shows a title, a line and buttons, each a label and what a tap does. */
function show(title, text, buttons = []) {
  $('title').textContent = title
  $('text').textContent = text
  $('buttons').replaceChildren(
    ...buttons.map(([label, tap]) => {
      const b = document.createElement('button')
      b.textContent = label
      b.onclick = tap
      return b
    }),
  )
}

/** The latest address the computer left for this phone: only what was encrypted for it counts. */
async function find(secret) {
  const topic = [...(await mac(secret, 'topic'))]
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 40)
  const key = await crypto.subtle.importKey('raw', await mac(secret, 'address'), 'AES-GCM', false, ['decrypt'])
  const res = await fetch(`https://ntfy.sh/mf${topic}/json?poll=1&since=all`, { cache: 'no-store' })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  let last
  for (const line of (await res.text()).split('\n').filter(Boolean))
    try {
      const bytes = fromBase64url(JSON.parse(line).message)
      const text = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12))
      const said = JSON.parse(new TextDecoder().decode(text))
      if (HOST.test(said.host) && !(said.at < last?.at)) last = said
    } catch {}
  return last
}
/** Whether the computer answers there. */
const answers = host =>
  fetch(`https://${host}/phone/me`, { cache: 'no-store', signal: AbortSignal.timeout(10_000) }).then(
    res => res.status === 204 || res.status === 401,
    () => false,
  )

let trying
/** Opens a computer once it can be reached, trying again meanwhile. */
async function open(computer) {
  clearTimeout(trying)
  show('Finding your computer', computer.name)
  const said = await find(computer.find).catch(() => undefined)
  if (said && (await answers(said.host))) {
    const time = Date.now()
    const proof = base64url(await mac(computer.key, `open|${said.host}|${time}`))
    return location.assign(`https://${said.host}/#open=${computer.id}.${time}.${proof}`)
  }
  show(
    `${computer.name} isn't answering`,
    navigator.onLine
      ? 'It may be asleep, offline, or have phone access turned off. This page keeps trying.'
      : 'This phone is offline.',
    [['Try now', () => open(computer)], ...(computers().length > 1 ? [['Other computers', choose]] : [])],
  )
  trying = setTimeout(open, 10_000, computer)
}
const tapped = computer => () => {
  keep(computers().map(c => ({ ...c, tapped: Date.now() })))
  open(computer)
}
function choose() {
  clearTimeout(trying)
  const list = computers()
  const names = list.map(c => c.name)
  if (!list.length)
    return show(
      'Pair this phone',
      'On your computer, open machinefish, then Settings, Phone. Press Add phone and scan the code with your camera.',
    )
  if (list.length === 1 && Date.now() - list[0].tapped < TAP_MS) return open(list[0])
  show(
    'Open machinefish',
    list.length > 1 ? 'Which computer?' : '',
    list.map((c, i) => [names.indexOf(c.name) < i ? `${c.name} (${i + 1})` : c.name, tapped(c)]),
  )
}

/** Fetches this phone's key with the link its computer sent it on with. The link stays in the address bar until the
 * page is left, so adding it to the Home Screen takes it along: iOS gives that page a storage of its own. */
async function join(id, secret, token) {
  const nonce = crypto.randomUUID()
  const hash = await crypto.subtle.digest('SHA-256', utf8.encode(`${token}.${nonce}`))
  // As the hub works it out.
  const check = String(new DataView(hash).getUint32(0) % 1_000_000).padStart(6, '0')
  show(
    'Pairing',
    `If your computer asks, press Allow there, but only if it shows ${check.slice(0, 3)} ${check.slice(3)}.`,
  )
  let refused
  for (let n = 0; n < 30 && !refused; n++) {
    const said = await find(secret).catch(() => undefined)
    const res =
      said &&
      (await fetch(`https://${said.host}/phone/join`, {
        method: 'POST',
        body: JSON.stringify({ id, token, nonce }),
      }).catch(() => undefined))
    if (res?.ok) {
      const { key, name } = await res.json()
      const computer = { id, find: secret, key, name, tapped: 0 }
      keep([...computers().filter(c => c.id !== id), computer])
      return show(
        'This phone is paired',
        'Add this page to your Home Screen now, from your browser’s Share or ⋮ menu. It opens your computer from anywhere. On an iPhone, open it from there once while you’re at your computer, which asks you to allow it again.',
        [['Open machinefish', tapped(computer)]],
      )
    }
    refused = res?.status === 403
    if (!refused) await new Promise(r => setTimeout(r, 2000))
  }
  history.replaceState(null, '', location.pathname)
  show(
    'That didn’t pair',
    refused
      ? 'It wasn’t allowed in time, or the link was used or is over an hour old. Scan a new code on your computer.'
      : 'Your computer isn’t answering. Scan a new code there.',
    computers().length ? [['My computers', choose]] : [],
  )
}

const [, id, secret, token] = /^#([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(location.hash) ?? []
const mine = computers().find(c => c.id === id)
if (id && !mine) join(id, secret, token)
else {
  history.replaceState(null, '', location.pathname)
  if (mine) open(mine)
  else choose()
}
// Back from the computer's page, it's shown as it was left.
window.addEventListener('pageshow', e => e.persisted && choose())
window.addEventListener('hashchange', () => location.reload())
