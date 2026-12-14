import { NDKEvent, NDKRelaySet, giftWrap, giftUnwrap } from '@nostr-dev-kit/ndk'
import type { NDKUser } from '@nostr-dev-kit/ndk'
import { ndk, devPublishRelaySet, localRelayUrl, authorQueryRelaySet } from './ndk'
import { makeRelayConnectionFilter } from './relayFilter'
import { resolveMovedRelay } from './relayAliases'
import { fetchLatestReplaceableEvent } from './fetchLatestReplaceable'

// NIP-17 direct messages: an unsigned kind:14 "rumor" gets sealed (kind:13)
// then gift-wrapped (kind:1059) via NDK's own giftWrap()/giftUnwrap()
// helpers — NIP-44 encryption + a throwaway ephemeral wrap key, so
// relays only see two random-looking pubkeys, not who's really talking to
// whom. NDK implements the crypto; this module just wires it to the app's
// signer/publish conventions.

export type DecryptedDm = {
  id: string
  wrapId: string
  senderPubkey: string
  recipientPubkey: string
  content: string
  createdAt: number
  // 14 = chat message, 15 = encrypted file message (lib/dmFiles.ts).
  kind: number
  tags: string[][]
}

export const DM_RELAY_LIST_KIND = 10050
const RELAY_LIST_KIND = 10002

// Shared with useDmRelayList.ts, which reads/writes the active user's own
// kind:10050 list — same tag shape, named once rather than duplicated.
//
// Real bug found and fixed 2026-08-27, live in production: NIP-17's own
// spec text is explicit — "The event MUST include a list of relay tags"
// — kind:10050 uses the tag name "relay", not "r" (unlike kind:10002's
// NIP-65 "r" tags, an easy mix-up since every other relay-list kind in
// this codebase does use "r"). This function originally read "r" tags,
// which meant it never correctly parsed a real, spec-compliant kind:10050
// published by another client — confirmed live against a real one (an
// older list on the user's own identity, published by 0xchat, using
// correct "relay" tags) that this code would have silently returned zero
// relays for. Also meant useDmRelayList.save() published a genuinely
// non-compliant event: a real NIP-17 client reading it correctly (per
// spec, "if such a list is not found... clients shouldn't try") would
// have concluded the user has no DM relay preference at all — worse than
// publishing nothing, since it replaced (kind:10050 is plain
// replaceable) an older, correctly-tagged list that had real relays in
// it. Fixed by matching "relay", not "r" — the shared function means
// fixing it once corrects both the read side and the write side.
export function parseDmRelayTags(tags: string[][]): string[] {
  return tags.filter((t) => t[0] === 'relay' && !!t[1]).map((t) => t[1])
}

// Matches the 8s per-publish convention used everywhere else in this
// codebase (Composer.tsx, useFollowing.ts, the group hooks, etc.).
const DM_PUBLISH_TIMEOUT_MS = 8000
// A real, previously-unbounded hang, not hypothetical: a recipient's
// kind:10002 write-relay list can legitimately have 20+ entries (a real
// production identity's list checked while diagnosing a stuck "Sending…"
// report had 24), and sendDirectMessage fans the gift wrap out to every
// one of them via NDKRelaySet.fromRelayUrls + a single Promise.all — one
// slow or hanging relay in that untrusted, discovered set (unlike
// devPublishRelaySet's small set of known-good relays) stalled the
// entire send indefinitely, with no per-call timeout anywhere in this
// file to bound it. This wraps the *whole* operation in one hard
// ceiling so the UI can never hang forever regardless of how many
// relays were discovered or how badly any one of them misbehaves —
// defense in depth on top of, not instead of, the per-publish timeouts
// below (a per-relay timeout bounds a slow OK/ack; this bounds
// everything, including a stall during the relay connection itself).
const DM_SEND_OVERALL_TIMEOUT_MS = 15000

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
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

// Same private/local-address guard used for outbox-discovered relays in
// ndk.ts (relayFilter.ts) — reused directly here rather than relying on
// NDK's pool-level relayConnectionFilter, because NDKRelaySet.fromRelayUrls()
// adds a relay to its own local set even when the pool refuses to register
// it (traced through NDK's source: pool.addRelay() checks the filter, but
// fromRelayUrls() unconditionally adds the NDKRelay object to the relay
// set it returns regardless of that refusal, and RelaySet.publish() iterates
// that local set directly — so the pool-level filter alone would NOT have
// stopped a publish attempt to a blocked address). A recipient's published
// relay list is untrusted third-party data, same category as outbox
// discovery, and could otherwise be used to make this app probe a
// visitor's private network.
const isAllowedRelayUrl = makeRelayConnectionFilter(localRelayUrl)

// Looks up where a recipient actually wants to receive DMs, so a message
// reaches them on whatever NIP-17 client they use — not just other
// NOSTRAS users pointed at the same relay via devPublishRelaySet. Per
// NIP-17, a kind:10050 "DM relay list" is preferred (a purpose-specific
// list, since gift wraps are meant to avoid leaking to a user's regular
// read/write relays and blending into that traffic defeats the point);
// falls back to their general NIP-65 kind:10002 write relays if they
// haven't published one. Returns [] (not a throw) if neither exists or
// the lookup fails — sendDirectMessage still works via devPublishRelaySet
// alone in that case, just with the same local-only reach it always had.
//
// Cached per recipient (2026-12-14): a message with files sends one
// kind:14 plus one kind:15 per file, and each lookup can wait out the
// full replaceable-event window (~15 s with no relay list), so the
// waits added up. A found list is kept 5 minutes, an empty one 1 minute.
const dmRelayCache = new Map<string, { relays: string[]; at: number }>()

export async function discoverRecipientDmRelays(pubkey: string): Promise<string[]> {
  const cached = dmRelayCache.get(pubkey)
  if (cached && Date.now() - cached.at < (cached.relays.length > 0 ? 300_000 : 60_000)) return cached.relays
  const relays = await lookupRecipientDmRelays(pubkey)
  dmRelayCache.set(pubkey, { relays, at: Date.now() })
  return relays
}

async function lookupRecipientDmRelays(pubkey: string): Promise<string[]> {
  try {
    // Scoped to authorQueryRelaySet — same unscoped-authors-filter bug
    // class already found and fixed elsewhere in this app (see
    // authorQueryRelaySet's own comment in ndk.ts). Without this, a race
    // against NDK's CONNECTED-only relay fallback could make a real
    // recipient relay list look empty, silently falling back to
    // devPublishRelaySet's local-only reach — the exact "the message
    // never actually reached the recipient's real client" failure mode
    // this whole function exists to prevent in the first place.
    //
    // Uses fetchLatestReplaceableEvent, not plain ndk.fetchEvent(), as
    // of 2026-08-17 — even scoped, fetchEvent() hardcodes
    // closeOnEose:true and can converge on a stale relay's copy of these
    // replaceable lists (kind:10050/10002) before a slower relay's
    // fresher one arrives — same race found and fixed for
    // useFollowing.ts/useFollowCounts.ts (see that dated CLAUDE.md
    // entry). A stale DM relay list here has the same real consequence
    // this whole function was built to avoid: a message silently never
    // reaching the recipient's actual current client.
    const dmList = await fetchLatestReplaceableEvent(
      { kinds: [DM_RELAY_LIST_KIND], authors: [pubkey] },
      authorQueryRelaySet,
    )
    const dmRelays = dmList ? parseDmRelayTags(dmList.tags) : []
    if (dmRelays.length > 0) return dmRelays.map(resolveMovedRelay).filter(isAllowedRelayUrl)

    const relayList = await fetchLatestReplaceableEvent(
      { kinds: [RELAY_LIST_KIND], authors: [pubkey] },
      authorQueryRelaySet,
    )
    // NIP-65: messages *to* someone go to their read (inbox) relays,
    // not their write relays (fixed 2026-12-14; this used to pick write).
    const readRelays =
      relayList?.tags
        .filter((t) => t[0] === 'r' && !!t[1] && t[2] !== 'write')
        .map((t) => t[1]) ?? []
    return readRelays.map(resolveMovedRelay).filter(isAllowedRelayUrl)
  } catch {
    return []
  }
}

// NIP-17 expects a copy of the gift wrap addressed to the sender too, so
// a conversation still shows the sender's own sent messages on reload —
// without this, only the recipient's copy would ever decrypt for us.
//
// `kind`/`extraTags` send a NIP-17 kind:15 file message (content = the
// encrypted file's URL, tags from encryptAndUploadFile) through the same
// seal/wrap/publish path.
// Where *my* DMs land (2026-12-14): other apps deliver to my kind:10050
// list, or without one to the read relays of my kind:10002 list, often
// relays NOSTRAS doesn't read by default (MMO's old NIP-04 DMs were only
// on relay.mostr.pub). Both lists are merged so nothing sent under either
// rule is missed; capped so a huge relay list can't open dozens of sockets.
const MAX_INBOX_RELAYS = 16

export async function discoverOwnDmInboxRelays(pubkey: string): Promise<string[]> {
  try {
    const [dmList, relayList] = await Promise.all([
      fetchLatestReplaceableEvent({ kinds: [DM_RELAY_LIST_KIND], authors: [pubkey] }, authorQueryRelaySet),
      fetchLatestReplaceableEvent({ kinds: [RELAY_LIST_KIND], authors: [pubkey] }, authorQueryRelaySet),
    ])
    const urls = [
      ...(dmList ? parseDmRelayTags(dmList.tags) : []),
      ...(relayList?.tags.filter((t) => t[0] === 'r' && !!t[1] && t[2] !== 'write').map((t) => t[1]) ?? []),
    ]
    const unique: string[] = []
    for (const u of urls.map(resolveMovedRelay).filter(isAllowedRelayUrl)) {
      const key = u.replace(/\/+$/, '')
      if (!unique.some((x) => x.replace(/\/+$/, '') === key)) unique.push(u)
    }
    return unique.slice(0, MAX_INBOX_RELAYS)
  } catch {
    return []
  }
}

export async function sendDirectMessage(
  recipient: NDKUser,
  content: string,
  kind = 14,
  extraTags: string[][] = [],
): Promise<void> {
  const me = ndk.activeUser
  if (!ndk.signer || !me) throw new Error('No signer connected')

  const rumor = new NDKEvent(ndk, {
    kind,
    content,
    tags: [['p', recipient.pubkey], ...extraTags],
    created_at: Math.floor(Date.now() / 1000),
  })

  const [wrapForRecipient, wrapForSelf, recipientRelayUrls] = await Promise.all([
    giftWrap(rumor, recipient),
    giftWrap(rumor, me),
    discoverRecipientDmRelays(recipient.pubkey),
  ])

  const publishes = [
    wrapForRecipient.publish(devPublishRelaySet, DM_PUBLISH_TIMEOUT_MS),
    wrapForSelf.publish(devPublishRelaySet, DM_PUBLISH_TIMEOUT_MS),
  ]
  if (recipientRelayUrls.length > 0) {
    const recipientRelaySet = NDKRelaySet.fromRelayUrls(recipientRelayUrls, ndk)
    publishes.push(wrapForRecipient.publish(recipientRelaySet, DM_PUBLISH_TIMEOUT_MS))
  }

  await withTimeout(
    Promise.all(publishes),
    DM_SEND_OVERALL_TIMEOUT_MS,
    'Sending timed out — one or more relays may be unreachable',
  )
}

// NIP-04 (kind:4), the old DM format many apps used for years. Read-only
// in NOSTRAS (2026-12-14): shown in the conversation, replies go out as
// NIP-17. Unlike a gift wrap, sender and recipient are public, and the
// event's own created_at is the real send time.
export const LEGACY_DM_KIND = 4

export async function decryptNip04Dm(event: NDKEvent, myPubkey: string): Promise<DecryptedDm | null> {
  try {
    if (!ndk.signer || event.kind !== LEGACY_DM_KIND) return null
    const recipient = event.tags.find((t) => t[0] === 'p')?.[1]
    if (!recipient || !event.content) return null
    const mine = event.pubkey === myPubkey
    if (!mine && recipient !== myPubkey) return null
    const peer = mine ? recipient : event.pubkey
    const content = await ndk.signer.decrypt(ndk.getUser({ pubkey: peer }), event.content, 'nip04')
    if (!content) return null
    return {
      id: event.id,
      wrapId: event.id,
      senderPubkey: event.pubkey,
      recipientPubkey: recipient,
      createdAt: event.created_at ?? 0,
      content,
      kind: LEGACY_DM_KIND,
      tags: event.tags,
    }
  } catch {
    return null
  }
}

// Returns null for anything that doesn't decrypt/parse as a valid rumor —
// e.g. a gift wrap addressed to someone else that happened to also
// mention us, or a malformed event. Failing closed here (skip, don't
// throw) matters since this runs per-event inside a live subscription.
export async function decryptGiftWrap(wrap: NDKEvent): Promise<DecryptedDm | null> {
  try {
    const rumor = await giftUnwrap(wrap, undefined, ndk.signer)
    const recipientTag = rumor.tags.find((t) => t[0] === 'p')
    if (!rumor.pubkey || !recipientTag?.[1] || !rumor.content) return null
    return {
      id: rumor.id,
      wrapId: wrap.id,
      senderPubkey: rumor.pubkey,
      recipientPubkey: recipientTag[1],
      // The rumor's created_at is the real send time; the wrap's own
      // created_at is deliberately randomized by NIP-59 to prevent
      // timing correlation across gift wraps, so it's never used for
      // display.
      createdAt: rumor.created_at ?? 0,
      content: rumor.content,
      kind: rumor.kind ?? 14,
      tags: rumor.tags,
    }
  } catch {
    return null
  }
}
