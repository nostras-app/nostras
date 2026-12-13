import { useState, type KeyboardEvent } from 'react'
import { NDKRelaySet, NDKSubscriptionCacheUsage, profileFromEvent, type NDKEvent } from '@nostr-dev-kit/ndk'
import { getCachedProfile, setCachedProfile } from '../hooks/useProfile'
import { ndk, localRelaySet, localRelayUrl, publicRelayUrls } from '../lib/ndk'
import { resolvePubkeyInput, resolveNoteReference } from '../lib/resolvePubkey'
import { makeRelayConnectionFilter } from '../lib/relayFilter'
import type { NDKKind } from '@nostr-dev-kit/ndk'
import { viewProfile, viewNote } from '../lib/navigation'
import { FeedItem } from './Feed'
import { SearchIcon } from './icons'
import { KIND_POLL } from '../lib/poll'
import { KIND_FORUM_THREAD } from '../lib/forum'
import { KIND_PODCAST_EPISODE } from '../lib/podcast'
import { KIND_LISTING } from '../lib/listing'
import { KIND_JOB_OFFER } from '../lib/job'
import { isSecureImageUrl } from '../lib/parseContent'
import { searchPeople, containsSearchWords, type PersonResult } from '../lib/peopleSearch'

// Same kind list useNoteFeed.ts subscribes the main feed to — search had
// been kind:1-only since it was first built, so every other content type
// this app supports (articles, zap goals, polls, forum threads, podcast
// episodes, listings, and now job offers) was structurally unsearchable
// through this UI even though the relay's own NIP-50 index
// (server/search.go) has always indexed them regardless of kind. Found
// live while verifying NIP-99 listings: a real published listing,
// confirmed present via a direct `nak req --search` against the relay,
// came back "No results" through this exact search box.
const SEARCH_KINDS = [
  1,
  30023,
  9041,
  KIND_POLL as NDKKind,
  KIND_FORUM_THREAD,
  KIND_PODCAST_EPISODE,
  KIND_LISTING,
  KIND_JOB_OFFER,
]

type State = 'idle' | 'loading' | 'results' | 'empty' | 'error'

// Same untrusted-third-party-data guard already used for outbox-discovered
// relays and DM recipient relay lists — an nevent's relay hints come from
// whoever encoded the link, not from us, so they're filtered through the
// same private/local-address check before ever being used to construct a
// relay set.
const isAllowedRelayUrl = makeRelayConnectionFilter(localRelayUrl)

// Real bug (2026-08-09): unlike ndk.fetchEvent() (singular), which has a
// hard 10s internal fallback, ndk.fetchEvents() (plural, used below) only
// ever resolves on the queried relay's EOSE — if that connection never
// completes (a network hiccup, a slow/unreachable relay), the promise
// never settles and the UI is stuck on "Searching…" forever with no
// error and no way out. Reported live: a user's search hung indefinitely
// with zero feedback. Wrapping in an explicit timeout, same withTimeout
// pattern already used in lib/remoteSigner.ts.
const SEARCH_TIMEOUT_MS = 10000

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Search timed out')), ms)
    promise.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      },
    )
  })
}

function PersonRow({ person }: { person: PersonResult }) {
  const open = () => {
    // A person found only on a search relay may have no profile on the
    // relays the profile page reads (seen 2026-12-13: "Anonymous"). Hand
    // it the profile we already have, unless one is already loaded.
    if (!getCachedProfile(person.pubkey)) setCachedProfile(person.pubkey, profileFromEvent(person.event))
    viewProfile(person.pubkey)
  }
  return (
    <li className="follow-list-row search-person-row">
      <button type="button" className="feed-item-avatar-btn" onClick={open} title={`View ${person.name}'s profile`}>
        {isSecureImageUrl(person.picture) ? (
          <img className="avatar" src={person.picture} alt="" />
        ) : (
          <span className="avatar-fallback">{person.name.charAt(0)}</span>
        )}
      </button>
      <button type="button" className="feed-item-name-btn follow-list-name-btn search-person-name" onClick={open}>
        <span className="feed-item-name">{person.name}</span>
        {person.nip05 && <span className="search-person-nip05">{person.nip05}</span>}
      </button>
    </li>
  )
}

export function SearchView() {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<NDKEvent[]>([])
  const [people, setPeople] = useState<PersonResult[]>([])
  const [state, setState] = useState<State>('idle')
  const [errorMessage, setErrorMessage] = useState('Search failed — is the local relay running?')

  async function handleSearch() {
    const trimmed = query.trim()
    if (!trimmed || state === 'loading') return

    // Real user-reported gap (2026-08-07): there was no way to look up an
    // unfamiliar pubkey from a notification — NIP-50 search only matches
    // note *content*, so pasting a raw pubkey/npub here (not a search
    // term at all) always came back empty. Detect identity-shaped input
    // — hex, npub, or nprofile, whatever form someone happened to copy —
    // and jump straight to that profile instead of running it as a
    // (guaranteed-empty) content search.
    const pubkey = resolvePubkeyInput(trimmed)
    if (pubkey) {
      viewProfile(pubkey)
      return
    }

    // Same idea for a specific note (note1.../nevent1...) — e.g. a link
    // copied from another client while triaging /engage candidates.
    // Closes a real, previously-documented gap (see lib/navigation.ts's
    // viewNote): there was no way to open an arbitrary external note in
    // NOSTRAS at all, only profiles and articles.
    const noteRef = resolveNoteReference(trimmed)
    if (noteRef) {
      setState('loading')
      try {
        // Union of the app's own known-good relays and the nevent's own
        // relay hints (filtered) — mirrors sendDirectMessage's own
        // "union of our relays and discovered ones" approach in lib/dm.ts,
        // so a note resolves whether or not the hints turn out to be
        // useful, and never solely trusts untrusted hint data alone.
        const hintUrls = noteRef.relays.filter(isAllowedRelayUrl)
        const relaySet = NDKRelaySet.fromRelayUrls(
          Array.from(new Set([localRelayUrl, ...publicRelayUrls, ...hintUrls])),
          ndk,
        )
        const event = await ndk.fetchEvent({ ids: [noteRef.id] }, undefined, relaySet)
        if (event) {
          viewNote(event)
          setState('idle')
        } else {
          setErrorMessage("Couldn't find that note on any known relay.")
          setState('error')
        }
      } catch {
        setErrorMessage("Couldn't find that note on any known relay.")
        setState('error')
      }
      return
    }

    setState('loading')
    setErrorMessage('Search failed — is the local relay running?')
    // People and notes run in parallel; either one finding something is a
    // result. A failed note search with people found still shows them.
    const peopleSearch = searchPeople(trimmed).catch(() => [] as PersonResult[])
    // ONLY_RELAY: NDK's cache doesn't implement full-text search, so a
    // default/cache-aware fetch would silently blend in cached kind:1
    // events that match on structural fields (kind) but not the actual
    // search term — bypass it entirely so results only reflect the
    // relay's real NIP-50 match.
    const noteSearch = withTimeout(
      ndk.fetchEvents(
        { kinds: SEARCH_KINDS, search: trimmed, limit: 50 },
        { cacheUsage: NDKSubscriptionCacheUsage.ONLY_RELAY, closeOnEose: true },
        localRelaySet,
      ),
      SEARCH_TIMEOUT_MS,
    ).then(
      (found) =>
        Array.from(found)
          .filter((e) => containsSearchWords(`${e.content} ${e.tags.map((t) => t[1] ?? '').join(' ')}`, trimmed))
          .sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0)),
      () => null,
    )
    const [foundPeople, sorted] = await Promise.all([peopleSearch, noteSearch])
    setPeople(foundPeople)
    setResults(sorted ?? [])
    if (sorted === null && foundPeople.length === 0) setState('error')
    else setState(foundPeople.length > 0 || (sorted?.length ?? 0) > 0 ? 'results' : 'empty')
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.key === 'Enter') handleSearch()
  }

  return (
    <div className="search-view">
      <div className="field-row">
        <input
          className="input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Search people and notes, or paste an npub or note link…"
        />
        <button
          type="button"
          className="btn btn-primary"
          onClick={handleSearch}
          disabled={!query.trim() || state === 'loading'}
        >
          {state === 'loading' ? 'Searching…' : 'Search'}
        </button>
      </div>
      <p className="field-hint">
        Nostr has no central search index. Notes are searched on NOSTRAS's
        own relay (NIP-50, the protocol's search extension), so you'll find
        what reached it, not the whole network. People are searched by name
        on our relay and on two public search relays (relay.ditto.pub and
        search.nos.today), which see the words you search for but not who
        you are. To open a profile or note directly, paste its npub,
        nprofile, hex key, note1 or nevent1 link.
      </p>

      {state === 'idle' && (
        <div className="feed-empty">
          <SearchIcon className="feed-empty-icon" />
          <p>Search people and notes</p>
          <p className="feed-empty-hint">Type something and hit Enter.</p>
        </div>
      )}

      {state === 'empty' && (
        <div className="feed-empty">
          <p>No results for "{query.trim()}".</p>
        </div>
      )}

      {state === 'error' && (
        <p className="alert-error">{errorMessage}</p>
      )}

      {state === 'results' && (
        <>
          {people.length > 0 && (
            <section className="search-section">
              <h3 className="search-section-title">People</h3>
              <ul className="follow-list search-people">
                {people.map((person) => (
                  <PersonRow key={person.pubkey} person={person} />
                ))}
              </ul>
            </section>
          )}
          {results.length > 0 && (
            <section className="search-section">
              {people.length > 0 && <h3 className="search-section-title">Notes</h3>}
              <ul className="feed">
                {results.map((event) => (
                  <FeedItem key={event.id} event={event} />
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  )
}
