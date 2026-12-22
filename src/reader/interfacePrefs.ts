import { useSyncExternalStore } from 'react'

const KEY = 'hermes_interface_prefs'
const EVENT = 'hermes-interface-prefs'
const defaults = { fontSize: 16, sidebarWidth: 300 }
const clamp = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
let cachedRaw: string | null | undefined
let cached = defaults
let sessionOnly = false

function read() {
  if (sessionOnly) return cached
  try {
    const raw = localStorage.getItem(KEY)
    if (raw !== cachedRaw) {
      cachedRaw = raw
      const value = raw ? JSON.parse(raw) : defaults
      cached = {
        fontSize: clamp(value?.fontSize, 16, 22, 16),
        sidebarWidth: clamp(value?.sidebarWidth, 240, 520, 300),
      }
    }
  } catch { /* Storage unavailable: keep session preferences. */ }
  return cached
}

function subscribe(notify: () => void) {
  window.addEventListener(EVENT, notify)
  window.addEventListener('storage', notify)
  return () => {
    window.removeEventListener(EVENT, notify)
    window.removeEventListener('storage', notify)
  }
}

export function useInterfacePrefs() {
  const prefs = useSyncExternalStore(subscribe, read, () => defaults)
  return [prefs, (patch: Partial<typeof defaults>) => {
    const next = { ...read(), ...patch }
    cached = {
      fontSize: clamp(next.fontSize, 16, 22, 16),
      sidebarWidth: clamp(next.sidebarWidth, 240, 520, 300),
    }
    try {
      cachedRaw = JSON.stringify(cached)
      localStorage.setItem(KEY, cachedRaw)
    } catch { sessionOnly = true }
    window.dispatchEvent(new Event(EVENT))
  }] as const
}
