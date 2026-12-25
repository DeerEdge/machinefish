import { useEffect, useRef, useState } from 'react'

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
function transcribe(audio: Float32Array, final: boolean, onDownload: () => void) {
  worker ??= new Worker(new URL('./speech.worker.ts', import.meta.url), { type: 'module' })
  const w = worker
  // Whisper makes up words, "you" mostly, for silence.
  let energy = 0
  for (const x of audio) energy += x * x
  if (energy / audio.length < 1e-6) return Promise.resolve('')
  return new Promise<string>((resolve, reject) => {
    w.onmessage = ({ data }: MessageEvent<{ download?: true; text?: string; error?: string }>) => {
      if (data.download) onDownload()
      else if (data.error !== undefined) reject(new Error(data.error))
      else resolve(data.text ?? '')
    }
    w.postMessage({ audio, final }, [audio.buffer])
  })
}

const RATE = 16000
// A long take is cut into segments, so each pass over what's been said stays quick.
const SEGMENT = 20 * RATE
const FRAME = RATE / 10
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
 * (`onText`, the take so far), then once more in full; `abort` drops it. */
async function record(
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
  let state: 'on' | 'stop' | 'abort' = 'on'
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
  ;(async () => {
    try {
      while (state === 'on') {
        const audio = concat(chunks)
        if (audio.length > SEGMENT) {
          const cut = quietest(audio)
          said = join(said, await heard(audio.slice(0, cut), true))
          // What came in meanwhile stays.
          chunks = [concat(chunks).slice(cut)]
          tell(said)
        } else if (audio.length > RATE / 2) tell(join(said, await heard(audio)))
        await new Promise(r => setTimeout(r, 150))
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

/** Voice input for a text field: adds what it hears, live, to the end of the field's text. In a browser that's its
 * speech recognition, until a pause or `toggle` again; in the desktop app, this computer's, until `toggle`. */
export function useDictation(setText: (text: string) => void) {
  const [listening, setListening] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const current = useRef<Pick<Recognition, 'stop' | 'abort'>>(undefined)
  useEffect(() => () => current.current?.abort(), [])

  function toggle(field: HTMLTextAreaElement) {
    if (current.current) return current.current.stop()
    setError('')
    if (window.machinefish) {
      // What this take has put at the end of the field, replaced as it hears more; typing elsewhere keeps it.
      let shown = ''
      const show = (words: string) => {
        const text = field.value
        const base = shown && text.endsWith(shown) ? text.slice(0, -shown.length) : text
        shown = words && `${base && !/\s$/.test(base) ? ' ' : ''}${words}`
        setText(base + shown)
      }
      const end = (error = '') => {
        current.current = undefined
        setListening(false)
        setStatus('')
        setError(error)
      }
      return record(show, setStatus, end).then(
        r => {
          // The button goes off at stop; until the last pass ends, a send still drops the words.
          current.current = {
            stop: () => {
              r.stop()
              setListening(false)
            },
            abort: r.abort,
          }
          setListening(true)
        },
        (e: Error) =>
          setError(e.name === 'NotAllowedError' || e.message === BLOCKED ? BLOCKED : `Dictation: ${e.message}`),
      )
    }
    if (!Speech) return
    const before = field.value.trimEnd()
    const r = new Speech()
    r.interimResults = true
    r.onresult = e => {
      const words = Array.from(e.results, result => result[0].transcript).join('')
      setText([before, words.trim()].filter(Boolean).join(' '))
    }
    r.onerror = e => {
      if (!QUIET.has(e.error)) setError(e.error === 'not-allowed' ? BLOCKED : `Dictation: ${e.error}`)
    }
    r.onend = () => {
      current.current = undefined
      setListening(false)
    }
    setError('')
    r.start()
    current.current = r
    setListening(true)
  }

  // Abort, not stop: a message just sent mustn't come back with the last words appended.
  const cancel = () => current.current?.abort()
  return { supported: !!(Speech || window.machinefish), listening, status, error, toggle, cancel }
}
