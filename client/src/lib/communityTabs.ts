import { useSyncExternalStore } from 'react'

// Communities (2026-12-13): NIP-29 groups and NIP-72 boards live under one
// nav entry with two tabs. The routes stay separate ('communities' and
// 'boards'), so group links (?group=) and board views work unchanged.

export type CommunityTab = 'communities' | 'boards'

const LAST_TAB_KEY = 'nostras-communities-tab'

// The last tab opened, per device only (localStorage, not a published
// NIP-78 preference: a tab choice isn't worth an event).
export function lastCommunityTab(): CommunityTab {
  try {
    return localStorage.getItem(LAST_TAB_KEY) === 'boards' ? 'boards' : 'communities'
  } catch {
    return 'communities'
  }
}

export function rememberCommunityTab(tab: CommunityTab) {
  try {
    localStorage.setItem(LAST_TAB_KEY, tab)
  } catch {
    // Private mode or blocked storage: the tab just isn't remembered.
  }
}

// One search box shared by both tabs, so switching tabs keeps the words.
// Module-level store: both list views stay mounted (see CLAUDE.md).
let query = ''
const listeners = new Set<() => void>()

export function setCommunitySearch(value: string) {
  query = value
  for (const l of listeners) l()
}

export function useCommunitySearch(): string {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => query,
  )
}

// Case-insensitive match of every word against a name and description.
export function matchesCommunitySearch(search: string, ...fields: (string | undefined)[]): boolean {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const hay = fields.filter(Boolean).join(' ').toLowerCase()
  return words.every((w) => hay.includes(w))
}
