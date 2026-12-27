import { useSyncExternalStore } from 'react'

const compact = matchMedia('(max-width: 640px)')
function subscribe(change: () => void) {
  compact.addEventListener('change', change)
  return () => compact.removeEventListener('change', change)
}
export const useCompact = () => useSyncExternalStore(subscribe, () => compact.matches)
export const touchKeyboard = () => matchMedia('(pointer: coarse)').matches
