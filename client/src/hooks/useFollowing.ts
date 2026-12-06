import { useCallback, useEffect, useState } from 'react'
import { NDKEvent } from '@nostr-dev-kit/ndk'
import { ndk, devPublishRelaySet, authorQueryRelaySet } from '../lib/ndk'
import { fetchLatestReplaceableEvent } from '../lib/fetchLatestReplaceable'
import { useActiveUser } from './useActiveUser'

// kind:3 contact list — same fetch-then-republish pattern as useBookmark
// (kind:10003) and the mute list. `p` tags are the followed pubkeys;
// toggle() only ever adds/removes the one `p` tag it's touching and
// preserves everything else about the list (other tags, content) as-is,
// since some clients still put legacy relay-list JSON in kind:3's content.
//
// Real bug found and fixed (2026-08-07), reported as "Follow works
// inconsistently": two real gaps, not one. (1) toggle() had no guard
// against running before the initial fetch of the CURRENT list
// completed — if a user clicked Follow before that fetch resolved,
// `tags` was still `[]`, and since kind:3 is a *replaceable* event, the
// publish would have overwritten their entire real contact list with
// just the one new follow. Real risk, not hypothetical, especially for
// a large list (slower to fetch) or a relay under load (more likely to
// still be loading when a quick click happens). (2) NDKEvent.publish()
// defaults to a 2.5s per-relay timeout, and the click handler
// (ProfileView.tsx) had no .catch() at all — a publish that took even
// slightly longer than 2.5s (demonstrated as a real possibility under
// load; see the outbox-aggregation incident in CLAUDE.md) became a
// silent unhandled promise rejection: no error shown, no state update,
// button just appears to do nothing. Fixed by (a) refusing to toggle
// while the initial fetch is still in flight, (b) passing an explicit,
// more realistic 8s timeout matching this project's other load-related
// fixes, and (c) catching publish failures into a real `error` state
// the UI can show instead of swallowing them.
const PUBLISH_TIMEOUT_MS = 8000

// The last follow list seen for each account, so a returning user's
// Following feed starts at once instead of after the 5 s kind:3 fetch
// window (2026-12-06: first note at 6-7.6 s, ~5 s of it this fetch). Only
// the feed reads it: `loading` stays true until the fresh list arrives,
// so toggle() can never publish a list built from this cached copy.
const CACHE_PREFIX = 'nostras:follows-cache:'

function readCachedFollows(pubkey: string): string[] | null {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + pubkey)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    return Array.isArray(parsed) && parsed.every((p) => typeof p === 'string') ? parsed : null
  } catch {
    return null
  }
}

function writeCachedFollows(pubkey: string, pubkeys: string[]) {
  try {
    localStorage.setItem(CACHE_PREFIX + pubkey, JSON.stringify(pubkeys))
  } catch {
    // Storage full or blocked: the feed just waits for the fetch, as before.
  }
}

// Keeps the same array when the contents match, so the feed (keyed on the
// joined list) doesn't restart when the fresh list equals the cached one.
function sameOrNext(prev: string[], next: string[]) {
  return prev.length === next.length && prev.every((p, i) => p === next[i]) ? prev : next
}

export function useFollowing() {
  const activeUser = useActiveUser()
  const [pubkeys, setPubkeys] = useState<string[]>([])
  const [tags, setTags] = useState<string[][]>([])
  const [content, setContent] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!activeUser) {
      setPubkeys([])
      setTags([])
      setContent('')
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    // Scoped to authorQueryRelaySet (local relay + public bootstrap
    // relays, explicit), not left to NDK's own client-side outbox
    // resolution — an unscoped authors-filtered fetchEvent races against
    // real-time relay connection state (calculateRelaySetsFromFilter falls
    // back to pool.permanentAndConnectedRelays(), which only counts relays
    // already CONNECTED at call time) and can resolve on a stale/partial
    // relay subset before a newer copy elsewhere finishes connecting. Real
    // bug, not hypothetical (2026-08-09): a second identity's real follow
    // of another user lived only on relay.damus.io, a day newer than the
    // stale copy already on our own relay — this fetchEvent silently
    // returned the stale one, showing "Follow" instead of "Unfollow".
    // First fix scoped this to localRelaySet alone (correct, but slow for
    // anyone not already on our own relay — see authorQueryRelaySet's own
    // comment in lib/ndk.ts for why the explicit multi-relay set is both
    // correct AND fast).
    //
    // Even scoped, ndk.fetchEvent() still resolves on NDK's own internal
    // EOSE-convergence heuristic (hardcoded closeOnEose: true, not
    // overridable) rather than waiting for every relay in the set —
    // real, reported again 2026-08-17, not just theoretical: uses
    // fetchLatestReplaceableEvent instead, which always waits the full
    // window and keeps whichever copy has the highest created_at. See
    // that function's own comment for the full mechanism.
    setPubkeys(readCachedFollows(activeUser.pubkey) ?? [])
    fetchLatestReplaceableEvent({ kinds: [3], authors: [activeUser.pubkey] }, authorQueryRelaySet).then((event) => {
      if (cancelled) return
      const nextTags = event?.tags ?? []
      const nextPubkeys = nextTags.filter((t) => t[0] === 'p' && !!t[1]).map((t) => t[1])
      setTags(nextTags)
      setContent(event?.content ?? '')
      setPubkeys((prev) => sameOrNext(prev, nextPubkeys))
      // Don't cache "nothing found": that's as likely a slow relay as an
      // empty list, and the next load would show an empty feed at once.
      if (event) writeCachedFollows(activeUser.pubkey, nextPubkeys)
      setLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [activeUser])

  const isFollowing = useCallback((pubkey: string) => pubkeys.includes(pubkey), [pubkeys])

  const toggle = useCallback(
    async (pubkey: string) => {
      // Refuse to run before the initial fetch of the CURRENT list
      // resolves — `tags` would still be `[]`, and since kind:3 is
      // replaceable, publishing now would overwrite the user's entire
      // real contact list with just this one follow.
      if (!activeUser || busy || loading) return
      setBusy(pubkey)
      setError(null)
      try {
        const currentlyFollowing = pubkeys.includes(pubkey)
        const nextTags = currentlyFollowing
          ? tags.filter((t) => !(t[0] === 'p' && t[1] === pubkey))
          : [...tags, ['p', pubkey]]
        const event = new NDKEvent(ndk, { kind: 3, tags: nextTags, content })
        await event.publish(devPublishRelaySet, PUBLISH_TIMEOUT_MS)
        const nextPubkeys = nextTags.filter((t) => t[0] === 'p' && !!t[1]).map((t) => t[1])
        setTags(nextTags)
        setPubkeys(nextPubkeys)
        writeCachedFollows(activeUser.pubkey, nextPubkeys)
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Failed to update follow list')
      } finally {
        setBusy(null)
      }
    },
    [activeUser, pubkeys, tags, content, busy, loading],
  )

  // Adds several follows in one kind:3 publish (the starter follows'
  // "Follow all", StarterFollows.tsx). Same guards as toggle(): never
  // before the current list has loaded, and only ever appends `p` tags to
  // it, so nothing already in the list is lost. busy reads 'many'.
  const followMany = useCallback(
    async (toAdd: string[]) => {
      if (!activeUser || busy || loading) return
      const have = new Set(tags.filter((t) => t[0] === 'p').map((t) => t[1]))
      const fresh = [...new Set(toAdd)].filter((pk) => pk !== activeUser.pubkey && !have.has(pk))
      if (fresh.length === 0) return
      setBusy('many')
      setError(null)
      try {
        const nextTags = [...tags, ...fresh.map((pk) => ['p', pk])]
        const event = new NDKEvent(ndk, { kind: 3, tags: nextTags, content })
        await event.publish(devPublishRelaySet, PUBLISH_TIMEOUT_MS)
        const nextPubkeys = nextTags.filter((t) => t[0] === 'p' && !!t[1]).map((t) => t[1])
        setTags(nextTags)
        setPubkeys(nextPubkeys)
        writeCachedFollows(activeUser.pubkey, nextPubkeys)
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Failed to update follow list')
      } finally {
        setBusy(null)
      }
    },
    [activeUser, tags, content, busy, loading],
  )

  return { pubkeys, isFollowing, toggle, followMany, loading, busy, error }
}
