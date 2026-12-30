import { useEffect, useState, useSyncExternalStore } from 'react'

export const MODES = { light: 'Light', dark: 'Dark', system: 'Match system' }
/** Their colors are in tokens.css. */
export const PALETTES = {
  classic: 'Classic',
  ocean: 'Ocean',
  kelp: 'Kelp',
  coral: 'Coral',
  plum: 'Plum',
  sand: 'Sand',
}
type Look = { mode: keyof typeof MODES; palette: keyof typeof PALETTES }

const saved = <K extends string>(key: string, known: Record<K, string>, unset: K) =>
  (Object.keys(known) as K[]).find(k => k === localStorage.getItem(key)) ?? unset
const night = matchMedia('(prefers-color-scheme: dark)')
const subscribe = (l: () => void) => {
  night.addEventListener('change', l)
  return () => night.removeEventListener('change', l)
}

/** How the app looks here, and `dark`: whether that's dark right now. */
export function useTheme() {
  const [look, setLook] = useState<Look>(() => ({
    mode: saved('theme', MODES, 'system'),
    palette: saved('palette', PALETTES, 'classic'),
  }))
  const system = useSyncExternalStore(subscribe, () => night.matches)
  const { mode, palette } = look
  const dark = mode === 'system' ? system : mode === 'dark'
  useEffect(() => {
    Object.assign(document.documentElement.dataset, { theme: dark ? 'dark' : 'light', palette })
    localStorage.setItem('theme', mode)
    localStorage.setItem('palette', palette)
  }, [dark, mode, palette])
  return { mode, palette, dark, change: (next: Partial<Look>) => setLook(old => ({ ...old, ...next })) }
}
