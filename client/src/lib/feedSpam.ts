// Global-feed spam heuristic (2026-12-06). The Global tab shows whatever
// any relay sends, and the client comparison that day opened it on long
// base64 blobs, raw JSON payloads and "airdrop / claim your allocation"
// scam links from bot accounts: the first thing a new visitor sees.
//
// Deliberately narrow, and only ever applied to Global (Feed.tsx): never
// to Following, lists, profiles, threads or search, where the reader chose
// the authors. Hidden notes stay one tap away ("Show"), so a false
// positive costs a tap, not a lost note. Only kind:1 is checked; the other
// feed kinds (articles, polls, listings, jobs...) are structured events.

const URL_RE = /\bhttps?:\/\/\S+/gi
const NOSTR_URI_RE = /\bnostr:[a-z0-9]+/gi
// A bare domain with a path ("ai.example.cc/"): clients linkify these,
// and drainer notes use them to dodge "https://" checks.
const BARE_LINK_RE = /\b[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}\/\S*/i
// Long runs of base64/base64url/hex characters with no spaces.
const BLOB_TOKEN_RE = /^[A-Za-z0-9+/=_-]{80,}$/

// Phrases from wallet-drainer and fake-airdrop spam; they only count when
// the note also carries a link (the scam is always "click here").
const SCAM_RE =
  /\b(airdrop|claim (your|now|it)|eligible for|your allocation|wallet snapshot|snapshot (is )?ready|connect (your )?wallet|reward alert|reward pool|wallet qualifies|(eth|ethereum) (bonus|giveaway|reward|drop|address)|free eth|verify (your )?(wallet|on-?chain|activity)|check (your )?eligibility|(interaction|activity) reward|retrodrop|first \d+ wallets)\b|\bclaim\s*:/i

// Wallet-drainer domains seen across many rewordings of the same scam.
// The wording changes daily; the domain doesn't. Add new ones here.
const DRAINER_DOMAIN_RE = /\b(evmnest\.cc)\b/i

export function looksLikeFeedSpam(kind: number | undefined, content: string): boolean {
  if (kind !== 1) return false
  const text = content.trim()
  if (text.length === 0) return false

  // Raw JSON payloads (machine output posted as a note).
  if ((text.startsWith('{') && text.endsWith('}')) || (text.startsWith('[') && text.endsWith(']'))) {
    if (text.length > 15) {
      try {
        JSON.parse(text)
        return true
      } catch {
        // Not JSON after all; fall through.
      }
    }
  }

  const hasLink = URL_RE.test(text) || BARE_LINK_RE.test(text)
  URL_RE.lastIndex = 0

  // Encoded blobs: ignore links and nostr: references (legitimately long),
  // then see whether most of what's left is unbroken encoded text.
  const rest = text.replace(URL_RE, ' ').replace(NOSTR_URI_RE, ' ')
  const tokens = rest.split(/\s+/).filter(Boolean)
  const visible = tokens.reduce((n, t) => n + t.length, 0)
  const blob = tokens.filter((t) => BLOB_TOKEN_RE.test(t)).reduce((n, t) => n + t.length, 0)
  if (blob >= 120 && blob >= visible * 0.6) return true

  if (DRAINER_DOMAIN_RE.test(text)) return true
  if (hasLink && SCAM_RE.test(text)) return true

  return false
}
