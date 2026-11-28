// Zap-readiness check-up: read-only checks of a Nostr user's setup, the
// things that silently cost them zaps, DMs or reach. Never pays, never signs
// anything on their behalf. Requesting a plain invoice (no zap request) from
// their Lightning address is harmless: an unpaid invoice just expires.
//
// Every URL comes from a stranger's profile or relay list, so every request
// goes through safeUrl() first: https/wss only, no localhost or private,
// link-local or CGNAT addresses (this runs on the operator's desktop).
// Remaining gap: DNS could change between our lookup and fetch's own lookup
// (rebinding); acceptable for read-only GETs with no credentials.
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { WebSocket } from 'ws'
import { decode as decodeBolt11 } from 'light-bolt11-decoder'

const HTTP_TIMEOUT_MS = 8000
const WS_TIMEOUT_MS = 5000
const MAX_BODY_BYTES = 64 * 1024
const MAX_RELAYS_TESTED = 6

function isPrivateAddress(ip) {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number)
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) || // CGNAT
      (a === 169 && b === 254) || // link-local
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224 // multicast, reserved
    )
  }
  const v6 = ip.toLowerCase()
  if (v6.startsWith('::ffff:')) return isPrivateAddress(v6.slice(7))
  return (
    v6 === '::' || v6 === '::1' ||
    v6.startsWith('fc') || v6.startsWith('fd') || // unique local
    v6.startsWith('fe8') || v6.startsWith('fe9') || v6.startsWith('fea') || v6.startsWith('feb') || // link-local
    v6.startsWith('ff') // multicast
  )
}

// Returns a URL object if it's safe to contact, or throws with a reason.
export async function safeUrl(raw, protocols = ['https:']) {
  let url
  try {
    url = new URL(raw)
  } catch {
    throw new Error('not a valid URL')
  }
  if (!protocols.includes(url.protocol)) throw new Error(`only ${protocols.join('/')} allowed`)
  if (url.username || url.password) throw new Error('URL has credentials')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('local hostname')
  }
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true })
  if (!addrs.length) throw new Error('hostname does not resolve')
  if (addrs.some((a) => isPrivateAddress(a.address))) throw new Error('resolves to a private address')
  return url
}

async function getJson(raw) {
  const url = await safeUrl(raw)
  // NIP-05 says to ignore redirects; LNURL endpoints don't need them either.
  const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(HTTP_TIMEOUT_MS), headers: { accept: 'application/json' } })
  if (res.status >= 300 && res.status < 400) throw new Error(`redirects (HTTP ${res.status}), which wallets and clients don't follow`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > MAX_BODY_BYTES) throw new Error('response too large')
  let body
  try {
    body = JSON.parse(buf.toString('utf8'))
  } catch {
    throw new Error(`HTTP ${res.status}, not JSON`)
  }
  return { status: res.status, body }
}

function short(e) {
  return String(e?.message ?? e).replace(/\s+/g, ' ').slice(0, 160)
}

// --- Lightning address (lud16) -------------------------------------------

async function checkLightning(profile) {
  const lud16 = typeof profile.lud16 === 'string' ? profile.lud16.trim() : ''
  if (!lud16) {
    if (profile.lud06) {
      return { id: 'lightning', status: 'warn', detail: 'Only an old-style LNURL (lud06) is set, no Lightning address (lud16). Some clients only zap lud16.', fix: 'Add a Lightning address (name@domain) from your wallet to your profile.' }
    }
    return { id: 'lightning', status: 'fail', detail: 'No Lightning address in the profile, so nobody can zap you.', fix: 'Add a Lightning address (name@domain) from your wallet to your profile.' }
  }
  const m = lud16.match(/^([a-z0-9._+-]+)@([a-z0-9.-]+\.[a-z]{2,})$/i)
  if (!m) return { id: 'lightning', status: 'fail', detail: `"${lud16.slice(0, 80)}" is not a valid Lightning address.`, fix: 'It should look like name@domain, exactly as your wallet shows it.' }
  const [, name, domain] = m
  const base = { id: 'lightning', address: lud16 }
  let meta
  let httpStatus
  try {
    const r = await getJson(`https://${domain}/.well-known/lnurlp/${name.toLowerCase()}`)
    meta = r.body ?? {}
    httpStatus = r.status
  } catch (e) {
    return { ...base, status: 'fail', detail: `The address does not answer: ${short(e)}. Zaps to you fail.`, fix: 'Check the address in your wallet app (it may have changed or the service may be gone) and update your profile.' }
  }
  if (meta.status === 'ERROR' || meta.tag !== 'payRequest' || !meta.callback) {
    const why = [httpStatus >= 400 ? `HTTP ${httpStatus}` : '', meta.reason ?? meta.error ?? ''].filter(Boolean).join(', ').slice(0, 120)
    const gone = httpStatus === 404
    return { ...base, status: 'fail', detail: `${gone ? `${domain} doesn't know this address (${why})` : `The address answers but isn't a working payment endpoint${why ? ` (${why})` : ''}`}. Zaps to you fail.`, fix: gone ? 'The address was probably renamed or deleted at the provider. Copy the current one from your wallet app into your profile.' : 'Check the address in your wallet app and update your profile.' }
  }
  const minMsat = Number(meta.minSendable) || 1000
  const maxMsat = Number(meta.maxSendable) || 0
  // Ask for a plain invoice (no zap request) at the minimum, to prove the
  // wallet can actually issue one. Never paid.
  let invoiceOk = false
  let invoiceNote = ''
  try {
    const cb = await safeUrl(meta.callback)
    cb.searchParams.set('amount', String(minMsat))
    const { body } = await getJson(cb.toString())
    if (body.pr) {
      const amt = decodeBolt11(body.pr).sections.find((s) => s.name === 'amount')?.value
      invoiceOk = !amt || Number(amt) === minMsat
      if (!invoiceOk) invoiceNote = 'the invoice amount does not match what was asked'
    } else {
      invoiceNote = body.reason ? String(body.reason).slice(0, 120) : 'no invoice returned'
    }
  } catch (e) {
    invoiceNote = short(e)
  }
  if (!invoiceOk) {
    return { ...base, status: 'fail', detail: `The address answers, but the wallet would not issue an invoice (${invoiceNote}). Zaps to you fail.`, fix: 'Open your wallet app; it may be offline, out of inbound capacity or need re-linking.' }
  }
  const zapReady = meta.allowsNostr === true && /^[0-9a-f]{64}$/.test(meta.nostrPubkey ?? '')
  const range = `${Math.ceil(minMsat / 1000)}–${maxMsat ? Math.floor(maxMsat / 1000) : '?'} sats`
  if (!zapReady) {
    return { ...base, status: 'warn', detail: `Payments work (${range}), but the wallet doesn't support Nostr zaps (no allowsNostr), so payments arrive without a zap receipt and nobody sees them on the note.`, fix: 'Use a wallet whose Lightning address supports zaps (NIP-57).' }
  }
  if (minMsat > 21000) {
    return { ...base, status: 'warn', detail: `Zaps work, but the minimum is ${Math.ceil(minMsat / 1000)} sats, so small zaps (like 21) fail.`, fix: 'Lower the minimum in your wallet settings if it allows that.' }
  }
  return { ...base, status: 'ok', detail: `Zaps work: the wallet issues invoices and supports zap receipts (${range}).` }
}

// --- NIP-05 --------------------------------------------------------------

async function checkNip05(profile, pubkey) {
  const nip05 = typeof profile.nip05 === 'string' ? profile.nip05.trim() : ''
  if (!nip05) return { id: 'nip05', status: 'info', detail: 'No NIP-05 identifier. Optional, but it helps people know the account is really you.' }
  const m = nip05.match(/^(?:([a-z0-9._-]+)@)?([a-z0-9.-]+\.[a-z]{2,})$/i)
  if (!m) return { id: 'nip05', status: 'fail', detail: `"${nip05.slice(0, 80)}" is not a valid NIP-05 identifier.`, fix: 'It should look like name@domain.' }
  const name = (m[1] ?? '_').toLowerCase()
  const domain = m[2]
  const base = { id: 'nip05', identifier: nip05 }
  let body
  try {
    body = (await getJson(`https://${domain}/.well-known/nostr.json?name=${encodeURIComponent(name)}`)).body
  } catch (e) {
    return { ...base, status: 'fail', detail: `The NIP-05 domain does not answer correctly: ${short(e)}. Clients show you as unverified.`, fix: `Make https://${domain}/.well-known/nostr.json?name=${name} return your pubkey, or remove the identifier.` }
  }
  const listed = body?.names?.[name]
  if (!listed) return { ...base, status: 'fail', detail: `${domain} does not list the name "${name}". Clients show you as unverified.`, fix: 'Add the name to nostr.json on that domain, or fix the spelling in your profile.' }
  if (String(listed).toLowerCase() !== pubkey) return { ...base, status: 'fail', detail: `${domain} lists "${name}" for a different pubkey. Clients show you as unverified, or as someone else.`, fix: 'Point the name at your current pubkey (hex) in nostr.json.' }
  return { ...base, status: 'ok', detail: 'NIP-05 verifies.' }
}

// --- Relays --------------------------------------------------------------

function probeRelay(raw) {
  return new Promise(async (resolve) => {
    try {
      await safeUrl(raw, ['wss:'])
    } catch (e) {
      return resolve({ url: raw, ok: false, reason: short(e) })
    }
    const started = Date.now()
    let settled = false
    const ws = new WebSocket(raw, { handshakeTimeout: WS_TIMEOUT_MS, maxPayload: MAX_BODY_BYTES, followRedirects: false })
    const finish = (r) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        ws.terminate()
      } catch {}
      resolve({ url: raw, ...r })
    }
    const timer = setTimeout(() => finish({ ok: false, reason: 'timed out' }), WS_TIMEOUT_MS + 500)
    ws.on('open', () => finish({ ok: true, ms: Date.now() - started }))
    ws.on('error', (e) => finish({ ok: false, reason: short(e) }))
  })
}

function newest(events) {
  return events.sort((a, b) => b.created_at - a.created_at)[0] ?? null
}

// fetchEvents(filter, relayUrls, timeoutMs) is injected from tool.js so the
// check-up reuses its bounded, relay-scoped subscription helper.
export async function runCheckup(pubkey, { fetchEvents, profileRelays, reachRelays }) {
  const [profiles, relayLists, dmLists] = await Promise.all([
    fetchEvents({ kinds: [0], authors: [pubkey] }, profileRelays),
    fetchEvents({ kinds: [10002], authors: [pubkey] }, profileRelays),
    fetchEvents({ kinds: [10050], authors: [pubkey] }, profileRelays),
  ])
  const profileEv = newest(profiles)
  let profile = {}
  try {
    profile = JSON.parse(profileEv?.content ?? '{}') ?? {}
  } catch {}
  const checks = []

  if (!profileEv) {
    checks.push({ id: 'profile', status: 'fail', detail: 'No profile (kind:0) found on the big relays, so clients show you without a name or picture.', fix: 'Save your profile again in your client, with your relays connected.' })
  } else {
    const missing = ['name', 'picture', 'about'].filter((k) => !profile[k] && !(k === 'name' && profile.display_name))
    checks.push(missing.length
      ? { id: 'profile', status: 'warn', detail: `Profile found but missing: ${missing.join(', ')}.`, fix: 'Fill those in; people follow accounts they can recognize.' }
      : { id: 'profile', status: 'ok', detail: 'Profile has a name, picture and bio.' })
  }

  checks.push(await checkLightning(profile))
  checks.push(await checkNip05(profile, pubkey))

  // NIP-65 relay list: without one, other clients can't find your notes.
  const relayEv = newest(relayLists)
  const relayTags = (relayEv?.tags ?? []).filter((t) => t[0] === 'r' && typeof t[1] === 'string')
  const writeRelays = relayTags.filter((t) => t[2] !== 'read').map((t) => t[1])
  let deadRelays = new Set()
  if (!relayEv || !writeRelays.length) {
    checks.push({ id: 'relays', status: 'fail', detail: 'No relay list (NIP-65, kind:10002), so other clients don\'t know where to find your notes and many followers miss them.', fix: 'Set your relays in your client\'s relay settings and save; most clients publish the list for you.' })
  } else {
    const probes = await Promise.all(writeRelays.slice(0, MAX_RELAYS_TESTED).map(probeRelay))
    const dead = probes.filter((p) => !p.ok)
    deadRelays = new Set(dead.map((d) => d.url))
    const base = { id: 'relays', writeRelays: probes }
    if (dead.length === probes.length) {
      checks.push({ ...base, status: 'fail', detail: `None of your ${probes.length} write relays accept connections, so your notes may not reach anyone.`, fix: 'Replace them with relays that are up, then save your relay list.' })
    } else if (dead.length) {
      checks.push({ ...base, status: 'warn', detail: `${dead.length} of ${probes.length} write relays don't accept connections: ${dead.map((d) => d.url).join(', ')}.`, fix: 'Remove the dead ones from your relay list so clients stop trying them.' })
    } else {
      checks.push({ ...base, status: 'ok', detail: `Relay list found; all ${probes.length} write relays tested accept connections.` })
    }
  }

  // NIP-17 DM relays. Many people keep this list only on their own relays,
  // so also look on their write relays (the safe ones, a few) before saying
  // it's missing (seen 2026-11-28: a real list only on nostr.mom).
  let dmCandidates = dmLists
  if (!dmLists.length && writeRelays.length) {
    const own = []
    // Skip relays already found dead; the rest in list order, up to 15 (one
    // bounded 6 s query, so more relays cost no extra time).
    for (const url of writeRelays.filter((u) => !profileRelays.includes(u) && !deadRelays.has(u))) {
      if (own.length >= 15) break
      try {
        await safeUrl(url, ['wss:'])
        own.push(url)
      } catch {}
    }
    if (own.length) dmCandidates = await fetchEvents({ kinds: [10050], authors: [pubkey] }, own, 6000)
  }
  const dmEv = newest(dmCandidates)
  const dmRelays = (dmEv?.tags ?? []).filter((t) => t[0] === 'relay').map((t) => t[1])
  checks.push(dmRelays.length
    ? { id: 'dm_relays', status: 'ok', detail: `DM relay list (kind:10050) found: ${dmRelays.slice(0, 4).join(', ')}.` }
    : { id: 'dm_relays', status: 'warn', detail: 'No DM relay list (kind:10050), so private DMs (NIP-17) sent to you may never arrive.', fix: 'Open your client\'s DM or messaging settings and save your DM relays.' })

  // Reach: is the latest note visible on the big relays, one by one?
  const perRelay = await Promise.all(reachRelays.map(async (url) => {
    const ev = newest(await fetchEvents({ kinds: [1], authors: [pubkey], limit: 1 }, [url], 6000))
    return { url, latest: ev?.created_at ?? null }
  }))
  const latest = Math.max(0, ...perRelay.map((r) => r.latest ?? 0))
  if (!latest) {
    checks.push({ id: 'reach', status: 'warn', detail: `No notes found on ${reachRelays.join(', ')}.`, fix: 'Add at least one big public relay as a write relay.', perRelay })
  } else {
    const behind = perRelay.filter((r) => (r.latest ?? 0) < latest).map((r) => r.url)
    checks.push(behind.length
      ? { id: 'reach', status: 'warn', detail: `Your latest note is missing on: ${behind.join(', ')}. People reading from those relays don't see it.`, fix: 'Add one of those as a write relay.', perRelay }
      : { id: 'reach', status: 'ok', detail: `Your latest note is on all ${perRelay.length} big relays checked.`, perRelay })
  }

  return {
    profileName: String(profile.display_name || profile.name || '').slice(0, 60),
    summary: Object.fromEntries(checks.map((c) => [c.id, c.status])),
    checks,
  }
}
