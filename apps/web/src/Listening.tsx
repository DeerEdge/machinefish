import type { Task } from '@machinefish/protocol'
import { Mic } from 'lucide-react'
import s from './App.module.css'
import { firstLine, titleOf } from './activity'
import { useListening } from './dictation'

/** Says the microphone is still on for a chat that isn't on screen, and turns it off. */
export function Listening({ tasks }: { tasks: Task[] }) {
  const mic = useListening()
  if (!mic) return
  const task = tasks.find(t => t.id === mic.chat)
  return (
    <button type="button" className={s.listening} title="Stop listening; its words stay in the chat" onClick={mic.stop}>
      <Mic /> <span>Listening in {task ? firstLine(titleOf(task)) : 'a terminal chat'}</span>
    </button>
  )
}
