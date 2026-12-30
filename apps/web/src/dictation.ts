import { useEffect, useSyncExternalStore } from 'react'
import { draftOf, setDraft } from './drafts'

// lib.dom types the events but not the recognizer itself.
type Recognition = {
  interimResults: boolean
  onresult: ((e: SpeechRecognitionEvent) => void) | null
  onerror: ((e: SpeechRecognitionErrorEvent) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}
declare global {
  interface Window {
    SpeechRecognition?: new () => Recognition
    webkitSpeechRecognition?: new () => Recognition
  }
}

// Electron has the Web Speech API, but without Google's API key its speech service only answers "network", so the
// desktop app records the microphone and transcribes it on this computer, in a worker that loads the model on first use.
const Speech = window.machinefish ? undefined : (window.SpeechRecognition ?? window.webkitSpeechRecognition)
const QUIET = new Set(['aborted', 'no-speech'])
const BLOCKED = 'Microphone blocked'

let worker: Worker | undefined
// One at a time, as a take's last pass may overlap the next one's first.
let turn: Promise<unknown> = Promise.resolve()
function transcribe(audio: Float32Array, final: boolean, onDownload: () => void) {
  worker ??= new Worker(new URL('./speech.worker.ts', import.meta.url), { type: 'module' })
  const w = worker
  // Whisper makes up words, "you" mostly, for silence.
  let energy = 0
  for (const x of audio) energy += x * x
  if (energy / audio.length < 1e-5) return Promise.resolve('')
  const ask = () =>
    new Promise<string>((resolve, reject) => {
      w.onmessage = ({ data }: MessageEvent<{ download?: true; text?: string; error?: string }>) => {
        if (data.download) onDownload()
        else if (data.error !== undefined) reject(new Error(data.error))
        else resolve(data.text ?? '')
      }
      w.postMessage({ audio, final }, [audio.buffer])
    })
  const said = turn.then(ask, ask)
  turn = said
  return said
}

const RATE = 16000
// A long take is cut into segments, so each pass over what's been said stays quick.
const SEGMENT = 20 * RATE
const FRAME = RATE / 10
// How long the microphone stays on for a chat nobody looks at.
const AWAY = 15 * 60_000
const concat = (parts: Float32Array[]) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}
/** Where to cut a segment: the quietest tenth of a second in its last three, so no word is split. */
function quietest(audio: Float32Array) {
  let best = SEGMENT
  let least = Number.POSITIVE_INFINITY
  for (let at = SEGMENT - 3 * RATE; at + FRAME <= SEGMENT; at += FRAME) {
    let energy = 0
    for (let i = at; i < at + FRAME; i++) energy += audio[i] * audio[i]
    if (energy < least) [least, best] = [energy, at + FRAME / 2]
  }
  return best
}
const join = (...parts: string[]) =>
  parts
    .map(p => p.trim())
    .filter(Boolean)
    .join(' ')

/** Records the microphone at 16 kHz mono until `stop`, transcribing what's been said again and again as it goes
 * (`onText`, the take so far), then once more in full; `abort` drops it. While not `watched` it only transcribes each
 * finished segment, which costs little, and it stops by itself once that lasts. */
async function record(
  watched: () => boolean,
  onText: (text: string) => void,
  onStatus: (status: string) => void,
  onEnd: (error?: string) => void,
) {
  if ((await window.machinefish?.microphone?.()) === false) throw new Error(BLOCKED)
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  const context = new AudioContext({ sampleRate: RATE })
  const source = context.createMediaStreamSource(stream)
  // Deprecated, but it needs no module of its own, and its blocks of a quarter second are plenty.
  const node = context.createScriptProcessor(4096, 1, 1)
  let chunks: Float32Array[] = []
  let state = 'on' as 'on' | 'stop' | 'abort'
  node.onaudioprocess = e => {
    if (state === 'on') chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)))
  }
  source.connect(node)
  node.connect(context.destination)
  const downloading = () => onStatus('Downloading speech model…')
  const heard = (audio: Float32Array, final = false) =>
    transcribe(audio, final, downloading).finally(() => onStatus(''))
  // Nothing after an abort: a message just sent mustn't come back with these words.
  const tell = (text: string) => state !== 'abort' && onText(text)
  let said = ''
  let left: number | undefined
  ;(async () => {
    try {
      while (state === 'on') {
        left = watched() ? undefined : (left ?? Date.now())
        if (left && Date.now() - left > AWAY) break
        const audio = concat(chunks)
        if (audio.length > SEGMENT) {
          const cut = quietest(audio)
          said = join(said, await heard(audio.slice(0, cut), true))
          // What came in meanwhile stays.
          chunks = [concat(chunks).slice(cut)]
          tell(said)
        } else if (!left && audio.length > RATE / 2) tell(join(said, await heard(audio)))
        await new Promise(r => setTimeout(r, left ? 1000 : 150))
      }
      for (const track of stream.getTracks()) track.stop()
      node.disconnect()
      void context.close()
      if (state === 'abort') return onEnd()
      const rest = concat(chunks)
      tell(rest.length > RATE / 10 ? join(said, await heard(rest, true)) : said)
      onEnd()
    } catch (e) {
      for (const track of stream.getTracks()) track.stop()
      void context.close()
      onEnd(`Dictation: ${e instanceof Error ? e.message : e}`)
    }
  })()
  return {
    stop: () => {
      if (state === 'on') state = 'stop'
    },
    abort: () => {
      state = 'abort'
    },
  }
}

/** One use of the microphone for a chat; `done` once its last words are in. */
type Take = { listening: boolean; done: boolean; status: string; error: string; stop: () => void; abort: () => void }
const takes = new Map<string, Take>()
// The chats on screen.
const open = new Set<string>()
const listeners = new Set<() => void>()
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}
const notify = () => {
  for (const l of listeners) l()
}

/** Drops the words still to come: a message just sent mustn't come back with them. */
function cancel(chat: string) {
  takes.get(chat)?.abort()
  takes.delete(chat)
  notify()
}

/** How many characters two texts share at the start, and then at the end. */
function sameEnds(a: string, b: string) {
  const most = Math.min(a.length, b.length)
  let head = 0
  while (head < most && a[head] === b[head]) head++
  let tail = 0
  while (tail < most - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  return [head, tail]
}

function toggle(chat: string) {
  const last = takes.get(chat)
  if (last && !last.done) return last.stop()
  let take: Take = {
    listening: false,
    done: false,
    status: '',
    error: '',
    stop: () => cancel(chat),
    abort: () => {},
  }
  takes.set(chat, take)
  const dropped = () => takes.get(chat) !== take
  const set = (next: Partial<Take>) => {
    if (dropped()) return
    take = { ...take, ...next }
    takes.set(chat, take)
    notify()
  }
  const end = (error = '') => set({ listening: false, done: true, status: '', error })
  // What this take has put in the draft and where, replaced as it hears more; what's typed around it stays.
  let shown = ''
  let at = 0
  let wrote = ''
  let heard = 0
  let skip = 0
  const show = (words: string) => {
    if (dropped()) return
    const { text } = draftOf(chat)
    if (shown && text !== wrote) {
      const [head, tail] = sameEnds(wrote, text)
      if (wrote.length - tail <= at) at += text.length - wrote.length
      // Edited, they're the user's: only what's heard since is added.
      else if (head < at + shown.length) [shown, skip] = ['', heard]
    }
    if (!shown) at = text.length
    const all = words.split(/\s+/).filter(Boolean)
    heard = all.length
    const before = text.slice(0, at)
    const after = text.slice(at + shown.length)
    const own = all.slice(skip).join(' ')
    shown = own && `${before && !/\s$/.test(before) ? ' ' : ''}${own}`
    wrote = before + shown + after
    setDraft(chat, { text: wrote })
  }
  const begin = ({ stop, abort }: Pick<Take, 'stop' | 'abort'>) => {
    if (dropped()) return abort()
    // One chat has the microphone at a time.
    for (const t of takes.values()) if (t.listening) t.stop()
    // The button goes off at stop; until the last pass ends, a send still drops the words.
    const off = () => {
      stop()
      set({ listening: false })
    }
    set({ listening: true, stop: off, abort })
  }
  if (window.machinefish) {
    const watched = () => open.has(chat) && !document.hidden
    record(watched, show, status => set({ status }), end).then(begin, (e: Error) =>
      end(e.name === 'NotAllowedError' || e.message === BLOCKED ? BLOCKED : `Dictation: ${e.message}`),
    )
    return
  }
  if (!Speech) return
  const r = new Speech()
  r.interimResults = true
  r.onresult = e =>
    show(
      Array.from(e.results, result => result[0].transcript)
        .join('')
        .trim(),
    )
  r.onerror = e => {
    if (!QUIET.has(e.error)) end(e.error === 'not-allowed' ? BLOCKED : `Dictation: ${e.error}`)
  }
  r.onend = () => end(take.error)
  begin({ stop: () => r.stop(), abort: () => r.abort() })
  r.start()
}

/** Voice input for a chat: adds what it hears, live, to the end of its draft, on screen or not. In a browser that's its
 * speech recognition, until a pause or `toggle` again; in the desktop app, this computer's, until `toggle`. */
export function useDictation(chat: string) {
  const take = useSyncExternalStore(subscribe, () => takes.get(chat))
  useEffect(() => {
    open.add(chat)
    notify()
    return () => {
      open.delete(chat)
      notify()
    }
  }, [chat])
  return {
    supported: !!(Speech || window.machinefish),
    listening: !!take?.listening,
    status: take?.status,
    error: take?.error,
    toggle: () => toggle(chat),
    cancel: () => cancel(chat),
  }
}

/** The chat the microphone is on for while it isn't on screen, and what turns it off. */
export function useListening() {
  const chat = useSyncExternalStore(subscribe, () => [...takes].find(([c, t]) => t.listening && !open.has(c))?.[0])
  return chat === undefined ? undefined : { chat, stop: () => toggle(chat) }
}
