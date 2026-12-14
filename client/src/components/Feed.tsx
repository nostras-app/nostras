import { useEffect, useRef, useState } from 'react'
import type { NDKEvent } from '@nostr-dev-kit/ndk'
import { useProfile } from '../hooks/useProfile'
import { useNoteFeed } from '../hooks/useNoteFeed'
import { useFollowing } from '../hooks/useFollowing'
import { useActiveUser } from '../hooks/useActiveUser'
import { StarterFollows } from './StarterFollows'
import { useFollowSets } from '../hooks/useFollowSets'
import { useMuteList } from '../hooks/useMuteList'
import { useReferencedNote } from '../hooks/useReferencedNote'
import { formatRelativeTime } from '../lib/time'
import { viewProfile, viewNote } from '../lib/navigation'
import { getReplyToEventId } from '../lib/nip10'
import { isSecureImageUrl } from '../lib/parseContent'
import { getContentWarningReason } from '../lib/contentWarning'
import { getSubject } from '../lib/subject'
import { type FeedMode, loadFeedMode, FEED_MODE_KEY, publishCurrentPreferences } from '../lib/appData'
import { NoteContent } from './NoteContent'
import { EngagementBar } from './EngagementBar'
import { ArticleCard } from './ArticleCard'
import { ZapGoalCard } from './ZapGoalCard'
import { PollCard } from './PollCard'
import { DaoProposalFeedCard } from './DaoProposals'
import { ThreadCard } from './ThreadCard'
import { PodcastEpisodeCard } from './PodcastEpisodeCard'
import { ListingCard } from './ListingCard'
import { JobOfferCard } from './JobOfferCard'
import { KIND_POLL } from '../lib/poll'
import { isDaoProposalEvent } from '../lib/dao'
import { KIND_FORUM_THREAD } from '../lib/forum'
import { KIND_PODCAST_EPISODE } from '../lib/podcast'
import { KIND_LISTING } from '../lib/listing'
import { KIND_JOB_OFFER } from '../lib/job'
import { ReplyIcon } from './icons'

// Real user-reported gap (2026-08-07): replies rendered as ordinary,
// standalone notes with nothing indicating what they were replying to —
// this app has no threaded view yet (just a reply count on the original),
// so a reply floating in a feed with no context read as a non-sequitur.
// This doesn't build full threading, just a lightweight "Replying to
// <author>: <snippet>" line above the reply's own content, linking to the
// parent author's profile — the smallest fix that actually answers "which
// note was this a reply to."
// NIP-27 references in a snippet are 60+ characters with no break point
// (seen 2026-12-13 on an iPhone: a snippet starting with a raw
// "nostr:npub1…" widened the card and the page in Safari despite
// overflow-wrap). Shown short instead: "@npub1abcdef…" for people,
// "[note]" / "[article]" for events.
function shortenNostrRefs(text: string): string {
  return text.replace(/(?:nostr:)?((?:npub|nprofile|note|nevent|naddr)1[02-9ac-hj-np-z]{20,})/g, (_m, ref: string) => {
    if (ref.startsWith('npub') || ref.startsWith('nprofile')) return `@${ref.slice(0, 12)}…`
    if (ref.startsWith('naddr')) return '[article]'
    return '[note]'
  })
}

// The line opens the parent note itself (2026-12-14: from a reply
// notification there was no way to reach the post being answered); the
// author's profile is one click further, from that note.
export function ReplyContext({ replyToId }: { replyToId: string }) {
  const parent = useReferencedNote(replyToId)
  const parentProfile = useProfile(parent?.pubkey)

  if (!parent) {
    // Still resolving (or genuinely unfindable — same ambiguity
    // useReferencedNote already accepts) — a static line rather than a
    // skeleton, since this is a small secondary detail, not the note's
    // own content.
    return (
      <div className="feed-item-reply-context">
        <ReplyIcon /> Replying to a note…
      </div>
    )
  }

  const parentLabel =
    parentProfile?.name || parentProfile?.displayName || `${parent.author.npub.slice(0, 12)}…`
  const shortened = shortenNostrRefs(parent.content)
  const snippet = shortened.length > 80 ? `${shortened.slice(0, 80).trim()}…` : shortened

  return (
    <button
      type="button"
      className="feed-item-reply-context feed-item-reply-context-btn"
      onClick={() => viewNote(parent)}
      title="Open the note being replied to"
    >
      <ReplyIcon />
      <span>
        Replying to <strong>{parentLabel}</strong>
        {snippet && <span className="feed-item-reply-context-snippet">: “{snippet}”</span>}
      </span>
    </button>
  )
}

// Branches on event.kind here (not at each call site) so every place
// that already renders FeedItem — the global/following feed, search
// results, bookmarks, a profile's own notes — automatically gets article
// cards, zap goal cards, poll cards, and listing cards mixed in for
// kind:30023/9041/1068/30402 events too, no separate call needed.
export function FeedItem({ event }: { event: NDKEvent }) {
  const profile = useProfile(event.pubkey)
  const label = profile?.name || profile?.displayName || `${event.author.npub.slice(0, 12)}…`
  const replyToId = getReplyToEventId(event.tags)

  if (event.kind === 30023) {
    return <ArticleCard event={event} />
  }

  if (event.kind === 9041) {
    return <ZapGoalCard event={event} />
  }

  if (event.kind === KIND_POLL) {
    if (isDaoProposalEvent(event)) return <DaoProposalFeedCard event={event} />
    return <PollCard event={event} />
  }

  if (event.kind === KIND_FORUM_THREAD) {
    return <ThreadCard event={event} />
  }

  if (event.kind === KIND_PODCAST_EPISODE) {
    return <PodcastEpisodeCard event={event} />
  }

  if (event.kind === KIND_LISTING) {
    return <ListingCard event={event} />
  }

  if (event.kind === KIND_JOB_OFFER) {
    return <JobOfferCard event={event} />
  }

  return (
    <li className="feed-item">
      <button
        type="button"
        className="feed-item-avatar-btn"
        onClick={() => viewProfile(event.pubkey)}
        title={`View ${label}'s profile`}
      >
        {isSecureImageUrl(profile?.picture) ? (
          <img className="avatar" src={profile.picture} alt="" />
        ) : (
          <span className="avatar-fallback">{label.charAt(0)}</span>
        )}
      </button>
      <div className="feed-item-body">
        <div className="feed-item-meta">
          <button
            type="button"
            className="feed-item-name-btn"
            onClick={() => viewProfile(event.pubkey)}
          >
            <span className="feed-item-name">{label}</span>
          </button>
          {event.created_at && (
            <span className="feed-item-time">
              {formatRelativeTime(event.created_at)}
            </span>
          )}
        </div>
        {replyToId && <ReplyContext replyToId={replyToId} />}
        <NoteContent
          content={event.content}
          contentWarning={getContentWarningReason(event.tags)}
          subject={getSubject(event.tags)}
          tags={event.tags}
        />
        <div className="feed-item-footer">
          <EngagementBar event={event} />
        </div>
      </div>
    </li>
  )
}

export function FeedSkeleton() {
  return (
    <ul className="feed">
      {[0, 1, 2].map((i) => (
        <li key={i} className="feed-item feed-item-skeleton">
          <span className="skeleton skeleton-avatar" />
          <div className="feed-item-body">
            <span className="skeleton skeleton-line" style={{ width: '30%' }} />
            <span className="skeleton skeleton-line" style={{ width: '90%' }} />
            <span className="skeleton skeleton-line" style={{ width: '60%' }} />
          </div>
        </li>
      ))}
    </ul>
  )
}

const EMPTY_AUTHORS: string[] = []

export function Feed() {
  const [mode, setMode] = useState<FeedMode>(loadFeedMode)
  const {
    pubkeys: followingPubkeys,
    loading: followingLoading,
    isFollowing,
    toggle: toggleFollow,
    followMany,
    busy: followBusy,
    error: followError,
  } = useFollowing()
  const activeUser = useActiveUser()
  // Starter follows (StarterFollows.tsx) on Following until the account
  // follows a handful of people, so it stays reachable after the first one.
  const STARTER_UNTIL = 5
  // Real bug caught during verification, not shipped: effects fire on
  // the initial mount too, not just on subsequent changes. Without this
  // guard, a fresh device's very first render — local mode still at
  // whatever loadFeedMode()'s default is, before App.tsx's own NIP-78
  // fetch-and-apply effect has had a chance to resolve — would publish
  // that blank default and silently overwrite another device's already-
  // synced preferences in the race. Only an actual user-driven mode
  // change (Following/Global tab click) should ever publish.
  //
  // A plain "have I mounted yet" boolean ref isn't enough: React 18
  // StrictMode (enabled in main.tsx) deliberately double-invokes the
  // mount-time effect in dev to help surface exactly this class of bug
  // — a boolean flip on the first invocation looks like "already
  // mounted" to the second one, so it publishes anyway. Confirmed live:
  // the boolean version genuinely double-published a blank snapshot
  // right after a fresh import, before this fix. Comparing against the
  // *value* mode started at is invariant to how many times the effect
  // runs — it only ever publishes once mode has genuinely changed from
  // what it was when this component was created.
  const initialModeRef = useRef(mode)

  useEffect(() => {
    localStorage.setItem(FEED_MODE_KEY, mode)
    if (mode === initialModeRef.current) return
    // NIP-78: fire-and-forget — a toggle shouldn't block on a relay
    // round trip, and a failure here just means this device's choice
    // doesn't reach other devices this time, not that the toggle itself
    // failed (it already took effect locally via the line above).
    publishCurrentPreferences().catch(() => {})
  }, [mode])

  // Real, user-reported gap (2026-08-15): muting someone published a
  // real kind:10000 list correctly, but nothing actually filtered the
  // feed against it — a muted author's notes kept showing up exactly as
  // before. Scoped to Feed.tsx (Global/Following) only, not ProfileView's
  // own-notes list — you navigated to a profile directly, so seeing that
  // person's notes there even if muted is the expected, Twitter/Bluesky-
  // style convention, not a bug to also fix here.
  const { pubkeys: mutedPubkeys } = useMuteList()

  // NIP-51 follow sets — one extra tab per list (see useFollowSets.ts).
  const { sets: followSets, loading: followSetsLoading } = useFollowSets()
  const activeListD = mode.startsWith('list:') ? mode.slice(5) : null
  const activeList = activeListD ? followSets.find((s) => s.d === activeListD) ?? null : null

  // A persisted list tab whose list no longer exists (deleted here or on
  // another device, or synced from a different identity) falls back to
  // Global once lists have actually loaded — never while still loading.
  useEffect(() => {
    if (activeListD && !followSetsLoading && !activeList) setMode('global')
  }, [activeListD, followSetsLoading, activeList])

  const authors =
    mode === 'following' ? followingPubkeys : activeListD ? (activeList?.pubkeys ?? EMPTY_AUTHORS) : undefined

  // Global only: hide likely spam (lib/feedSpam.ts) unless the reader
  // asked to see it. Following and lists are never filtered.
  const [showSpam, setShowSpam] = useState(false)
  const { events, loading, newCount, newCountTruncated, showNew, spamCount } = useNoteFeed(
    authors,
    { holdNewEvents: true, excludePubkeys: mutedPubkeys, hideSpam: mode === 'global' && !showSpam },
  )

  function handleShowNew() {
    showNew()
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const showStarter = mode === 'following' && !followingLoading && followingPubkeys.length < STARTER_UNTIL

  function renderBody() {
    if (activeListD) {
      if (!activeList) return <FeedSkeleton />
      if (activeList.pubkeys.length === 0) {
        return (
          <div className="feed-empty">
            <p>Nobody on “{activeList.title}” yet.</p>
            <p className="feed-empty-hint">Tap the star on a profile to add people to this list.</p>
          </div>
        )
      }
    }
    if (mode === 'following' && followingPubkeys.length === 0) {
      // Still fetching the follow list: a skeleton, not "nobody posted".
      // Fetched and empty: the starter card above is the whole body.
      return followingLoading ? <FeedSkeleton /> : null
    }

    if (loading && events.length === 0) {
      return <FeedSkeleton />
    }

    if (events.length === 0) {
      return (
        <div className="feed-empty">
          <p>No notes yet.</p>
          <p className="feed-empty-hint">
            {mode === 'following'
              ? 'None of the people you follow have posted yet.'
              : activeList
                ? `Nobody on “${activeList.title}” has posted yet.`
                : 'Be the first to post something.'}
          </p>
        </div>
      )
    }

    return (
      <ul className="feed">
        {events.map((event) => (
          <FeedItem key={event.id} event={event} />
        ))}
      </ul>
    )
  }

  return (
    <div className="feed-view">
      <div className="feed-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'following'}
          className={`feed-tab${mode === 'following' ? ' feed-tab-active' : ''}`}
          onClick={() => setMode('following')}
        >
          Following
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'global'}
          className={`feed-tab${mode === 'global' ? ' feed-tab-active' : ''}`}
          onClick={() => setMode('global')}
        >
          Global
        </button>
        {followSets.map((set) => {
          const tabMode: FeedMode = `list:${set.d}`
          return (
            <button
              key={set.d}
              type="button"
              role="tab"
              aria-selected={mode === tabMode}
              className={`feed-tab${mode === tabMode ? ' feed-tab-active' : ''}`}
              onClick={() => setMode(tabMode)}
              title={`${set.title} (${set.pubkeys.length})`}
            >
              {set.title}
            </button>
          )
        })}
      </div>
      {newCount > 0 && (
        <button type="button" className="feed-new-pill" onClick={handleShowNew}>
          {newCount === 1
            ? 'New note'
            : `${newCount}${newCountTruncated ? '+' : ''} new notes`}
        </button>
      )}
      {mode === 'global' && (spamCount > 0 || showSpam) && (
        <p className="feed-spam-note">
          {showSpam ? 'Showing notes that look like spam.' : `${spamCount} likely spam ${spamCount === 1 ? 'note' : 'notes'} hidden.`}{' '}
          <button type="button" className="feed-spam-toggle" onClick={() => setShowSpam((v) => !v)}>
            {showSpam ? 'Hide them' : 'Show'}
          </button>
        </p>
      )}
      {showStarter && (
        <StarterFollows
          isFollowing={isFollowing}
          toggle={toggleFollow}
          followMany={followMany}
          loading={followingLoading}
          busy={followBusy}
          error={followError}
          selfPubkey={activeUser?.pubkey}
        />
      )}
      {renderBody()}
    </div>
  )
}
