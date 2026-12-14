// Relays that moved and now answer with an HTTP redirect. Browsers don't
// follow redirects on a WebSocket upgrade (the socket just fails with
// 1006), while server-side clients like nak do, so a relay list naming
// the old address silently loses everything stored there. Checked
// 2026-12-14: relay.mostr.pub 301s to relay.ditto.pub, which holds the
// old events (MMO's NIP-04 DMs were only reachable there).
const MOVED_RELAYS: Record<string, string> = {
  'relay.mostr.pub': 'wss://relay.ditto.pub',
}

export function resolveMovedRelay(url: string): string {
  try {
    const host = new URL(url).host
    return MOVED_RELAYS[host] ?? url
  } catch {
    return url
  }
}
