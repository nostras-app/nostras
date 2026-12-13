import { useEffect, useState } from 'react'
import { NDKSubscriptionCacheUsage, type NDKEvent, type NDKKind, type NDKSubscription } from '@nostr-dev-kit/ndk'
import { ndk } from '../lib/ndk'
import { boardsRelaySet, KIND_COMMUNITY_POST } from '../lib/community'

// Recent activity per board (2026-12-13), to rank the Boards tab: posts
// in the last 30 days, counted by distinct event id per board address.
// A few queries for all boards (an `a`-tag filter takes a list, sent in
// batches of ADDRESSES_PER_QUERY), not one per board. NIP-72 posts are kind:1111 today; older clients posted
// kind:1 with the same `a` tag, so both count. Big relays cap a query at
// a few hundred events, so very busy boards are undercounted: fine for
// ordering, which is all this is for. Collected for at most 8 s, so a
// slow relay can't hold the list back.
const WINDOW_DAYS = 30
const COLLECT_MS = 8000
// Addresses per request: in production the list reaches ~900 boards, and
// one REQ naming them all is ~90 KB, over some relays' message limits.
const ADDRESSES_PER_QUERY = 100

export function useBoardActivity(addresses: string[]): Map<string, number> {
  const [counts, setCounts] = useState<Map<string, number>>(new Map())
  const key = [...addresses].sort().join('|')

  useEffect(() => {
    if (!key) return
    const wanted = new Set(key.split('|'))
    const perBoard = new Map<string, Set<string>>()
    const since = Math.floor(Date.now() / 1000) - WINDOW_DAYS * 24 * 60 * 60
    const all = [...wanted]
    const subs: NDKSubscription[] = []
    for (let i = 0; i < all.length; i += ADDRESSES_PER_QUERY) {
      subs.push(
        ndk.subscribe(
          { kinds: [KIND_COMMUNITY_POST, 1 as NDKKind], '#a': all.slice(i, i + ADDRESSES_PER_QUERY), since, limit: 500 },
          { relaySet: boardsRelaySet, closeOnEose: true, cacheUsage: NDKSubscriptionCacheUsage.ONLY_RELAY },
        ),
      )
    }
    let pending = subs.length
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      for (const sub of subs) sub.stop()
      setCounts(new Map([...perBoard].map(([a, ids]) => [a, ids.size])))
    }
    const onEvent = (evt: NDKEvent) => {
      if ((evt.created_at ?? 0) < since) return
      for (const t of evt.tags) {
        if (t[0] !== 'a' || !wanted.has(t[1])) continue
        if (!perBoard.has(t[1])) perBoard.set(t[1], new Set())
        perBoard.get(t[1])!.add(evt.id)
      }
    }
    for (const sub of subs) {
      sub.on('event', onEvent)
      sub.on('eose', () => {
        pending -= 1
        if (pending === 0) finish()
      })
    }
    const timer = setTimeout(finish, COLLECT_MS)
    return () => {
      done = true
      clearTimeout(timer)
      for (const sub of subs) sub.stop()
    }
  }, [key])

  return counts
}
