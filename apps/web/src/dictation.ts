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

// Electron has the Web Speech API, but without Google's API key its speech service only answers "network",
// so the desktop app hands dictation to macOS instead.
const Speech = window.machinefish ? undefined : (window.SpeechRecognition ?? window.webkitSpeechRecognition)
const QUIET = new Set(['aborted', 'no-speech'])
const OFF = 'Turn on Dictation in System Settings › Keyboard'

/** Voice input for a text field: the browser's speech recognition, which appends what it hears to the field's text
 * until a pause or `toggle` again, or macOS Dictation in the desktop app, which types into the field itself. */
export function useDictation(setText: (text: string) => void) {
  const [listening, setListening] = useState(false)
  const [error, setError] = useState('')
  const current = useRef<Recognition>(undefined)
  useEffect(() => () => current.current?.abort(), [])

  function toggle(field: HTMLTextAreaElement) {
    if (current.current) return current.current.stop()
    if (window.machinefish?.dictate) {
      field.focus()
      return window.machinefish.dictate().then(on => setError(on ? '' : OFF))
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
      if (!QUIET.has(e.error)) setError(e.error === 'not-allowed' ? 'Microphone blocked' : `Dictation: ${e.error}`)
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
  // With Dictation off, the error comes with the way to its setting.
  const settings = error === OFF ? window.machinefish?.dictationSettings : undefined
  const dismiss = () => setError('')
  return { supported: !!(Speech || window.machinefish?.dictate), listening, error, settings, toggle, cancel, dismiss }
}
