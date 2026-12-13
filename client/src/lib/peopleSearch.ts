import { NDKRelaySet, NDKSubscriptionCacheUsage, type NDKEvent } from '@nostr-dev-kit/ndk'
import { ndk, localRelayUrl } from './ndk'

// People search (2026-12-13). Profiles (kind:0) searched by name over
// NIP-50. Our own relay indexes profile names since search index v3
// (server/search.go profileSearchDoc), but it only knows profiles that
// were published to it, so two public NIP-50 relays that index the wider
// network's profiles are asked too. Tested 2026-12-13: both found a user
// ("OK3E") that relay.nostr.band and relay.primal.net did not. These
// relays see the search words, nothing else (no auth, no pubkey).
export const PEOPLE_SEARCH_RELAYS = ['wss://relay.ditto.pub', 'wss://search.nos.today']

// Results come back from whichever relays answer within this window; a
// slow or dead search relay never blocks the others' results.
const PEOPLE_SEARCH_WINDOW_MS = 6000
const MAX_PEOPLE = 12

// NDK can't evaluate a NIP-50 `search` filter itself, so it hands a
// search subscription any event that matches the rest of the filter,
// including events arriving for other live subscriptions (the feeds stay
// mounted). Seen 2026-12-13: a fresh unrelated note listed under a search
// on a relay that held no notes at all. Keep only events whose text
// contains every search word.
export function containsSearchWords(text: string, term: string): boolean {
  const hay = text.toLowerCase()
  return term
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => hay.includes(word))
}

export type PersonResult = {
  pubkey: string
  name: string
  nip05?: string
  picture?: string
  event: NDKEvent
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

export function parsePerson(event: NDKEvent): PersonResult | null {
  let p: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(event.content)
    if (!parsed || typeof parsed !== 'object') return null
    p = parsed as Record<string, unknown>
  } catch {
    return null
  }
  const name = str(p.display_name) ?? str(p.displayName) ?? str(p.name)
  if (!name) return null
  return { pubkey: event.pubkey, name, nip05: str(p.nip05), picture: str(p.picture), event }
}

// Exact name or NIP-05 local-part matches first, then names that start
// with the term, then the rest in relay order.
function rank(person: PersonResult, term: string): number {
  const t = term.toLowerCase()
  const name = person.name.toLowerCase()
  const local = person.nip05?.toLowerCase().split('@')[0]
  if (name === t || local === t) return 0
  if (name.startsWith(t) || local?.startsWith(t)) return 1
  return 2
}

export function searchPeople(term: string): Promise<PersonResult[]> {
  return new Promise((resolve) => {
    const newest = new Map<string, NDKEvent>()
    const relaySet = NDKRelaySet.fromRelayUrls([localRelayUrl, ...PEOPLE_SEARCH_RELAYS], ndk)
    let done = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      sub.stop()
      const people = Array.from(newest.values())
        .map(parsePerson)
        .filter((p): p is PersonResult => p !== null)
        .map((p, i) => ({ p, i, r: rank(p, term) }))
        .sort((a, b) => a.r - b.r || a.i - b.i)
        .slice(0, MAX_PEOPLE)
        .map(({ p }) => p)
      resolve(people)
    }
    const sub = ndk.subscribe(
      { kinds: [0], search: term, limit: 20 },
      { cacheUsage: NDKSubscriptionCacheUsage.ONLY_RELAY, closeOnEose: true, relaySet },
    )
    sub.on('event', (event: NDKEvent) => {
      if (event.kind !== 0 || !containsSearchWords(event.content, term)) return
      const prev = newest.get(event.pubkey)
      if (!prev || (event.created_at ?? 0) > (prev.created_at ?? 0)) newest.set(event.pubkey, event)
    })
    sub.on('eose', finish)
    timer = setTimeout(finish, PEOPLE_SEARCH_WINDOW_MS)
  })
}
