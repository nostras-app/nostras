import { useSyncExternalStore } from 'react'
import { profileFromEvent, type NDKUserProfile } from '@nostr-dev-kit/ndk'
import { profileQueryRelaySet } from '../lib/ndk'
import { fetchLatestReplaceableEvent } from '../lib/fetchLatestReplaceable'
import { subscribeRelayStatus, getRelayGeneration } from '../lib/relayStatus'

// Module-level cache shared across all components so the same pubkey is
// never fetched more than once per session, and every subscriber re-renders
// when a profile is fetched or updated (e.g. after ProfileEditor saves).
const cache = new Map<string, NDKUserProfile | null>()
const inFlight = new Set<string>()
const listeners = new Set<() => void>()
// Bumped on every cache change, so useProfileCacheVersion() lets a
// component re-run work that reads several cached profiles at once
// (e.g. the marketplace filter matching seller names).
let version = 0

function notify() {
  version++
  for (const listener of listeners) listener()
}

// Real, reported bug (2026-09-06): a profile — including the active user's
// own — got permanently stuck rendering "Anonymous" for the rest of a
// session, alongside several other feed cards falling back to raw npubs.
// Root cause: fetchLatestReplaceableEvent() always waits its full 5s
// window and resolves null if zero relays in authorQueryRelaySet answer in
// time — plausible right at page load, before all three relays finish
// connecting — and ensureFetched() below caches that null with no expiry.
// Every other long-lived subscription hook in this app (useNoteFeed,
// useNotifications, useDirectMessages, useGroupList/Chat/Membership,
// MarketplaceView) already resubscribes on a genuine relay recovery via
// relayStatus.ts's shared `generation` counter — this cache never did.
// Fixed by clearing only the failed (null) entries on a real generation
// bump, so a pubkey that lost the race once gets a genuine retry once a
// relay is known reachable again, without forcing a redundant re-fetch of
// anything that already resolved successfully.
let lastProfileGeneration = getRelayGeneration()
subscribeRelayStatus(() => {
  const gen = getRelayGeneration()
  if (gen === lastProfileGeneration) return
  lastProfileGeneration = gen
  let hadFailure = false
  for (const [pubkey, profile] of cache) {
    if (profile === null) {
      cache.delete(pubkey)
      hadFailure = true
    }
  }
  if (hadFailure) notify()
})

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// When a lookup found nothing (null), the time it failed. A null used to
// stay for the whole session unless a relay reconnected, so a person
// looked up while a phone's relays were still connecting showed as a raw
// npub everywhere afterwards (seen 2026-12-13 in a DM header: "N" and
// npub1jxl2… for a user whose profile is on every relay we read). Now a
// failed lookup is retried when a view next asks: after 30 s, 2 min and
// 8 min, then not again (someone with no profile at all shouldn't be
// re-queried forever while a feed keeps re-rendering).
const failures = new Map<string, { at: number; count: number }>()
const NULL_RETRY_MS = 30000
const MAX_NULL_RETRIES = 3

function retryDue(pubkey: string): boolean {
  const f = failures.get(pubkey)
  if (!f || f.count > MAX_NULL_RETRIES) return false
  return Date.now() - f.at >= NULL_RETRY_MS * 4 ** (f.count - 1)
}

function ensureFetched(pubkey: string) {
  if (inFlight.has(pubkey)) return
  if (cache.has(pubkey) && (cache.get(pubkey) !== null || !retryDue(pubkey))) return
  inFlight.add(pubkey)
  // NDKUser.fetchProfile() internally does an authors-filtered
  // ndk.fetchEvent({kinds:[0], authors:[pubkey]}, opts) — its own `opts`
  // param doesn't have a documented relaySet field, but NDK's
  // fetchEvent() spreads opts into its internal subscribeOpts before
  // checking the (here-unused) third positional relaySet argument, so
  // opts.relaySet did flow through when this passed
  // {relaySet: authorQueryRelaySet} directly to fetchProfile(). That
  // fixed the original unscoped-CONNECTED-only-fallback bug (see
  // authorQueryRelaySet's own comment in lib/ndk.ts) but not a second,
  // narrower one: fetchEvent() *also* unconditionally hardcodes
  // closeOnEose:true (confirmed in NDK's own source — applied after
  // spreading opts, so a caller's own value is always overwritten),
  // which can let its EOSE-convergence heuristic resolve on a stale
  // relay's copy of this replaceable kind:0 event before a slower
  // relay's genuinely newer one arrives — the same race found and fixed
  // for useFollowing.ts/useFollowCounts.ts (2026-08-17, see that dated
  // CLAUDE.md entry). fetchProfile() has no way to opt out of
  // closeOnEose, so this bypasses it entirely: fetches the raw event via
  // fetchLatestReplaceableEvent (which never uses closeOnEose/eose at
  // all) and parses it with NDK's own exported profileFromEvent() —
  // the exact same parsing fetchProfile() itself uses internally, kept
  // in sync by construction rather than hand-rolled.
  fetchLatestReplaceableEvent({ kinds: [0], authors: [pubkey] }, profileQueryRelaySet)
    .then((event) => {
      const profile = event ? profileFromEvent(event) : null
      // Never replace a profile we already have with a failed lookup.
      if (profile || !cache.get(pubkey)) cache.set(pubkey, profile)
      if (profile) failures.delete(pubkey)
      else failures.set(pubkey, { at: Date.now(), count: (failures.get(pubkey)?.count ?? 0) + 1 })
      inFlight.delete(pubkey)
      notify()
    })
    .catch(() => {
      // Never leave inFlight permanently set on a rejection — without
      // this, a single failed fetch would silently block that pubkey
      // from ever being retried for the rest of the session (ensureFetched
      // refuses to re-run while inFlight.has(pubkey) is true).
      // fetchLatestReplaceableEvent itself never rejects, but
      // profileFromEvent() can throw on unparseable JSON content, so
      // this stays as a real safety net, not dead code.
      inFlight.delete(pubkey)
    })
}

export function setCachedProfile(pubkey: string, profile: NDKUserProfile) {
  cache.set(pubkey, profile)
  failures.delete(pubkey)
  notify()
}

export function useProfile(pubkey: string | undefined): NDKUserProfile | null {
  return useSyncExternalStore(subscribe, () => {
    if (!pubkey) return null
    ensureFetched(pubkey)
    return cache.get(pubkey) ?? null
  })
}

// Read-only lookup for code that matches on many pubkeys at once. Doesn't
// trigger a fetch; pair with useProfileCacheVersion() to re-run when
// profiles arrive.
export function getCachedProfile(pubkey: string): NDKUserProfile | null {
  return cache.get(pubkey) ?? null
}

export function useProfileCacheVersion(): number {
  return useSyncExternalStore(subscribe, () => version)
}
