import { nip19 } from '@nostr-dev-kit/ndk'

// NIP-27 mentions: a `nostr:npub1…` / `nostr:nprofile1…` in the text plus
// a ["p", pubkey] tag, so the mentioned person's client (and our relay's
// Web Push) notices it. Added for group chat (2026-12-13): "@John" typed
// as plain text notified nobody.
export function mentionPTags(content: string): string[][] {
  const seen = new Set<string>()
  for (const m of content.matchAll(/nostr:((?:npub|nprofile)1[02-9ac-hj-np-z]+)/g)) {
    try {
      const d = nip19.decode(m[1])
      const pk = d.type === 'npub' ? d.data : d.type === 'nprofile' ? d.data.pubkey : null
      if (typeof pk === 'string' && /^[0-9a-f]{64}$/.test(pk)) seen.add(pk)
    } catch {
      // Not a valid bech32 code: left as text, no tag.
    }
  }
  return [...seen].map((pk) => ['p', pk])
}

// The composer shows "@Name" while typing; on send each picked "@Name"
// becomes "nostr:npub1…". Longest names first, so "@Ann" doesn't eat the
// start of "@Anna".
export function expandMentions(text: string, picked: Map<string, string>): string {
  let out = text
  const labels = [...picked.keys()].sort((a, b) => b.length - a.length)
  for (const label of labels) {
    const npub = nip19.npubEncode(picked.get(label)!)
    out = out.split(`@${label}`).join(`nostr:${npub}`)
  }
  return out
}

// The "@partial" being typed right before the caret, if any.
export function mentionQueryAt(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret)
  const m = before.match(/(^|\s)@([^\s@]{0,30})$/)
  if (!m) return null
  return { start: caret - m[2].length - 1, query: m[2] }
}
