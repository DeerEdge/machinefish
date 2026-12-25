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
function transcribe(audio: Float32Array, onDownload: () => void) {
  worker ??= new Worker(new URL('./speech.worker.ts', import.meta.url), { type: 'module' })
  const w = worker
  return new Promise<string>((resolve, reject) => {
    w.onmessage = ({ data }: MessageEvent<{ download?: true; text?: string; error?: string }>) => {
      if (data.download) onDownload()
      else if (data.error !== undefined) reject(new Error(data.error))
      else resolve(data.text ?? '')
    }
    w.postMessage(audio, [audio.buffer])
  })
}

/** Records the microphone until `stop`, then transcribes it at 16 kHz mono; `abort` drops what was recorded. */
async function record(
  onText: (text: string) => void,
  onStatus: (status: string) => void,
  onEnd: (error?: string) => void,
) {
  if ((await window.machinefish?.microphone?.()) === false) throw new Error(BLOCKED)
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  const recorder = new MediaRecorder(stream)
  const chunks: Blob[] = []
  let keep = true
  recorder.ondataavailable = e => chunks.push(e.data)
  recorder.onstop = async () => {
    for (const track of stream.getTracks()) track.stop()
    if (!keep) return onEnd()
    onStatus('Transcribing…')
    try {
      const context = new AudioContext({ sampleRate: 16000 })
      const audio = (await context.decodeAudioData(await new Blob(chunks).arrayBuffer())).getChannelData(0)
      void context.close()
      const text = await transcribe(audio, () => onStatus('Downloading speech model…'))
      if (keep) onText(text)
      onEnd()
    } catch (e) {
      onEnd(`Dictation: ${e instanceof Error ? e.message : e}`)
    }
  }
  recorder.start()
  return {
    stop: () => recorder.state === 'recording' && recorder.stop(),
    abort: () => {
      keep = false
      if (recorder.state === 'recording') recorder.stop()
    },
  }
}

/** Voice input for a text field: appends what it hears to the field's text. In a browser that's its speech
 * recognition, until a pause or `toggle` again; in the desktop app, a recording until `toggle`, transcribed then. */
export function useDictation(setText: (text: string) => void) {
  const [listening, setListening] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const current = useRef<Pick<Recognition, 'stop' | 'abort'>>(undefined)
  useEffect(() => () => current.current?.abort(), [])

  function toggle(field: HTMLTextAreaElement) {
    if (current.current) return current.current.stop()
    const append = (words: string) => setText([field.value.trimEnd(), words.trim()].filter(Boolean).join(' '))
    setError('')
    if (window.machinefish) {
      const end = (error = '') => {
        current.current = undefined
        setListening(false)
        setStatus('')
        setError(error)
      }
      // The button goes off when recording stops; until transcribing ends, a send still drops the words.
      const progress = (status: string) => {
        setListening(false)
        setStatus(status)
      }
      return record(append, progress, end).then(
        r => {
          current.current = r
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
