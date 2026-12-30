import type { Image } from '@machinefish/protocol'
import { useSyncExternalStore } from 'react'

/** What's typed and attached in a chat but not sent yet. */
type Draft = { text: string; images: (Image & { url: string })[] }
const NONE: Draft = { text: '', images: [] }
const drafts = new Map<string, Draft>()
const listeners = new Set<() => void>()
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

export function draftOf(chat: string) {
  let draft = drafts.get(chat)
  if (!draft) {
    const text = localStorage.getItem(`draft:${chat}`)
    draft = text ? { text, images: [] } : NONE
    drafts.set(chat, draft)
  }
  return draft
}

export function setDraft(chat: string, change: Partial<Draft>) {
  const draft = { ...draftOf(chat), ...change }
  drafts.set(chat, draft)
  // Only the text outlives a reload: files would soon fill what a page may store, as a very long text can.
  try {
    if (draft.text) localStorage.setItem(`draft:${chat}`, draft.text)
    else localStorage.removeItem(`draft:${chat}`)
  } catch {}
  for (const l of listeners) l()
}

/** A chat's draft, kept while other chats and views are open. */
export const useDraft = (chat: string) => useSyncExternalStore(subscribe, () => draftOf(chat))
