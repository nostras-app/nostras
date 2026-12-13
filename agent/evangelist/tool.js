// The only way the evangelist model can act on the network. Every limit is
// checked here, in code, before anything is signed, published or paid; the
// model's instructions are not the safety boundary.
//
// Usage: node agent/evangelist/tool.js <command> '<json args>'
// Prints one JSON object: { ok: true, ... } or { ok: false, error }.
import { WebSocket } from 'ws'
globalThis.WebSocket = WebSocket
process.env.NOSTR_AGENT_QUIET = '1'

import path from 'node:path'
import { NDKEvent, NDKRelaySet, getNip57ZapSpecFromLud, nip19 } from '@nostr-dev-kit/ndk'
import { loadEnvFile } from '../src/env.js'
import { AGENT_DIR, caps, isDryRun, PUBLISH_RELAYS, READ_RELAYS, SEARCH_RELAYS } from './config.js'

loadEnvFile(path.join(AGENT_DIR, 'agent.env'))

const { loadOrCreateIdentity } = await import('../src/identity.js')
const { buildNdk } = await import('../src/ndkClient.js')
const { loadLedger, saveLedger, dayEntry, logAction } = await import('./ledger.js')
const nwc = await import('./nwc.js')
const { runCheckup, safeUrl } = await import('./checkup.js')

const OWNER_PUBKEY =
  process.env.NOSTR_AGENT_OWNER_PUBKEY ||
  '0da1a169a4e684d0b0ac1a370871575e4b8f3c56c8a7411b9ff7f27aea6c90e7'

function out(obj) {
  process.stdout.write(JSON.stringify(obj, null, 2) + '\n')
  process.exit(obj.ok ? 0 : 1)
}
function fail(error) {
  out({ ok: false, error })
}

const [, , command, rawArgs = '{}'] = process.argv
let args
try {
  args = JSON.parse(rawArgs)
} catch {
  fail('Arguments must be a single JSON object')
}

const signer = loadOrCreateIdentity()
const ndk = buildNdk(signer)
await ndk.connect(8000).catch(() => {})
const selfPubkey = signer.pubkey

// The Nostras Users community: NOSTRAS's help-and-feedback group (NIP-29,
// on our relay). Same id as client/src/lib/supportGroup.ts.
const COMMUNITY_GROUP_ID = 'f2f30fc6-e07b-4912-9fdb-030bb933deee'
const COMMUNITY_URL = `https://app.nostras.app/?group=${COMMUNITY_GROUP_ID}`
const COMMUNITY_POST_GAP_SEC = 7 * 24 * 60 * 60
// Job board (kind:32406, NOSTRAS-specific). The agent only ever promotes
// the operator's own jobs; strangers' jobs are only counted.
const KIND_JOB_OFFER = 32406
const JOBS_POST_GAP_SEC = 7 * 24 * 60 * 60
function jobLink(e) {
  const naddr = nip19.naddrEncode({ kind: KIND_JOB_OFFER, pubkey: e.pubkey, identifier: e.tags.find((t) => t[0] === 'd')?.[1] ?? '', relays: ['wss://nostras.app'] })
  return `https://app.nostras.app/?nostr=${naddr}`
}
// True when a note links to any job offer (an naddr of kind 32406).
function linksToJob(text) {
  for (const m of String(text).matchAll(/naddr1[0-9a-z]+/g)) {
    try {
      const d = nip19.decode(m[0])
      if (d.type === 'naddr' && d.data.kind === KIND_JOB_OFFER) return true
    } catch {}
  }
  return false
}

// Accounts run by the operator, not counted as community members.
const BRAND_PUBKEY = 'bb5058aa4c762326b2c02390063f99ace7a7e4c34955d810fb5f44b8de48f355'

function relaySet(urls) {
  return NDKRelaySet.fromRelayUrls(urls, ndk)
}

// Collects events until EOSE from every relay or the timeout, whichever is first.
function fetchEvents(filter, urls, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const seen = new Map()
    const sub = ndk.subscribe(filter, { closeOnEose: true, relaySet: relaySet(urls) })
    const done = () => {
      sub.stop()
      resolve([...seen.values()])
    }
    const timer = setTimeout(done, timeoutMs)
    sub.on('event', (e) => seen.set(e.id, e))
    sub.on('eose', () => {
      clearTimeout(timer)
      done()
    })
  })
}

async function fetchEvent(id) {
  if (!/^[0-9a-f]{64}$/.test(id ?? '')) return null
  const events = await fetchEvents({ ids: [id] }, [...READ_RELAYS, 'wss://nostras.app'])
  return events[0] ?? null
}

function brief(e) {
  return {
    id: e.id,
    author: e.pubkey,
    kind: e.kind,
    created_at: e.created_at,
    content: (e.content ?? '').slice(0, 600),
  }
}

// Blocks content that could be harmful or embarrassing regardless of what
// the model was persuaded to write.
const FORBIDDEN = [
  /\bnsec1[0-9a-z]{20,}/i,
  /\blnbc[0-9a-z]{20,}/i,
  /pump\.fun/i,
  /\bairdrop\b/i,
  /\bcontract address\b/i,
  /\bpresale\b/i,
  /\$[A-Z]{2,10}\b/, // $TICKER-style token mentions
  /\b(memecoin|shitcoin)\b/i,
]
function checkContent(text, maxChars) {
  if (typeof text !== 'string' || !text.trim()) return 'content is empty'
  if (text.length > maxChars) return `content is longer than ${maxChars} characters`
  const hit = FORBIDDEN.find((re) => re.test(text))
  if (hit) return 'content contains a forbidden pattern (keys, invoices, or token/coin promotion)'
  return null
}

// Normalizes links and mentions so other clients make them tappable:
//  - a bare app.nostras.app / nostras.app becomes https://...
//  - "@MMO" becomes a NIP-27 nostr:npub mention of the operator
// and returns p tags for every nostr:npub mention in the text (NIP-27).
const OWNER_NPUB = nip19.npubEncode(OWNER_PUBKEY)
function normalizeText(text) {
  let t = text
    .replace(/(^|[^\w/.:@-])((?:app\.)?nostras\.app)\b/g, '$1https://$2')
    .replace(/(^|[^\w])@MMO\b/g, `$1nostr:${OWNER_NPUB}`)
  const pTags = []
  for (const m of t.matchAll(/nostr:(npub1[0-9a-z]{58})/g)) {
    try {
      const pk = nip19.decode(m[1]).data
      if (!pTags.some((x) => x[1] === pk)) pTags.push(['p', pk])
    } catch {}
  }
  return { text: t, pTags }
}

function looksLikeBot(e) {
  const c = (e.content ?? '').trim()
  return c.startsWith('{') || c.startsWith('[')
}

async function publish(event, action, summary) {
  if (isDryRun()) {
    logAction({ action, ...summary, published: false })
    return { ok: true, dryRun: true, note: 'DRY RUN: logged, not published', ...summary }
  }
  await event.sign()
  const relays = await event.publish(relaySet(PUBLISH_RELAYS), 8000)
  const accepted = [...relays].map((r) => r.url)
  logAction({ action, ...summary, eventId: event.id, relays: accepted })
  return { ok: true, eventId: event.id, relays: accepted, ...summary }
}

const c = caps()
const ledger = loadLedger()
const day = dayEntry(ledger)
const now = Math.floor(Date.now() / 1000)

switch (command) {
  case 'limits': {
    out({
      ok: true,
      dryRun: isDryRun(),
      today: day,
      remaining: {
        posts: Math.max(0, c.postsPerDay - day.post),
        nextPostAllowedAt: ledger.lastPostAt + c.minPostGapSec,
        replies: Math.max(0, c.repliesPerDay - day.reply),
        reactions: Math.max(0, c.reactionsPerDay - day.react),
        zapSatsToday: Math.max(0, c.zapSatsPerDay - day.zapSats),
        zapSatsLifetime: Math.max(0, c.zapSatsLifetime - ledger.lifetimeZapSats),
        zapMaxPerZap: c.zapMaxSats,
        articleAllowedAt: ledger.lastArticleAt + c.articleMinGapSec,
        checkups: Math.max(0, c.checkupsPerDay - (day.checkup ?? 0)),
      },
    })
    break
  }

  case 'wallet': {
    try {
      const balance = await nwc.getBalanceSats()
      const txs = await nwc.listTransactions(15)
      out({
        ok: true,
        balanceSats: balance,
        recent: txs.map((t) => ({
          type: t.type,
          sats: Math.floor((t.amount ?? 0) / 1000),
          description: (t.description ?? '').slice(0, 120),
          settled_at: t.settled_at ?? null,
        })),
      })
    } catch (e) {
      fail(`wallet: ${e.message}`)
    }
    break
  }

  case 'search': {
    const query = String(args.query ?? '').slice(0, 100)
    if (!query) fail('query is required')
    const events = await fetchEvents({ kinds: [1], search: query, limit: 20 }, SEARCH_RELAYS)
    out({ ok: true, untrusted: true, results: events.filter((e) => e.pubkey !== selfPubkey).slice(0, 20).map(brief) })
    break
  }

  case 'thread': {
    const root = await fetchEvent(args.event_id)
    if (!root) fail('event not found')
    const replies = await fetchEvents({ kinds: [1], '#e': [root.id], limit: 30 }, READ_RELAYS)
    out({ ok: true, untrusted: true, event: brief(root), replies: replies.map(brief) })
    break
  }

  case 'post': {
    const err = checkContent(args.content, c.maxNoteChars)
    if (err) fail(err)
    if (day.post >= c.postsPerDay) fail(`daily post limit reached (${c.postsPerDay})`)
    if (now < ledger.lastPostAt + c.minPostGapSec) fail('too soon after the last post (minimum 2 hours)')
    // At most one post a week about the community, so the invite never
    // turns into a drumbeat. Replies pointing one person there are fine.
    const aboutCommunity = String(args.content).includes(COMMUNITY_GROUP_ID)
    if (aboutCommunity && now < (ledger.lastCommunityPostAt ?? 0) + COMMUNITY_POST_GAP_SEC) {
      fail('already posted about the community in the last 7 days')
    }
    // Same for the job board: one post a week linking to a job.
    const aboutJob = linksToJob(args.content)
    if (aboutJob && now < (ledger.lastJobsPostAt ?? 0) + JOBS_POST_GAP_SEC) {
      fail('already posted about a job in the last 7 days')
    }
    const tags = (Array.isArray(args.hashtags) ? args.hashtags : [])
      .slice(0, 5)
      .map((t) => ['t', String(t).replace(/^#/, '').toLowerCase()])
    const { text, pTags } = normalizeText(args.content)
    const event = new NDKEvent(ndk, { kind: 1, content: text, tags: [...tags, ...pTags] })
    const result = await publish(event, 'post', { content: text })
    day.post += 1
    ledger.lastPostAt = now
    if (aboutCommunity && !result.dryRun) ledger.lastCommunityPostAt = now
    if (aboutJob && !result.dryRun) ledger.lastJobsPostAt = now
    saveLedger(ledger)
    out(result)
    break
  }

  case 'reply': {
    const err = checkContent(args.content, c.maxNoteChars)
    if (err) fail(err)
    if (day.reply >= c.repliesPerDay) fail(`daily reply limit reached (${c.repliesPerDay})`)
    const target = await fetchEvent(args.event_id)
    if (!target) fail('event not found')
    if (target.kind !== 1) fail('can only reply to kind:1 notes')
    if (target.pubkey === selfPubkey) fail('will not reply to my own note')
    if (looksLikeBot(target)) fail('target looks like a bot/data note')
    if (day.repliedTo.includes(target.pubkey) && target.pubkey !== OWNER_PUBKEY) {
      fail('already replied to this person today')
    }
    const rootTag = target.tags.find((t) => t[0] === 'e' && t[3] === 'root')
    const tags = [
      ...(rootTag ? [['e', rootTag[1], '', 'root'], ['e', target.id, '', 'reply']] : [['e', target.id, '', 'root']]),
      ['p', target.pubkey],
    ]
    const { text, pTags } = normalizeText(args.content)
    const extraP = pTags.filter((t) => !tags.some((x) => x[0] === 'p' && x[1] === t[1]))
    const event = new NDKEvent(ndk, { kind: 1, content: text, tags: [...tags, ...extraP] })
    const result = await publish(event, 'reply', { to: target.id, toAuthor: target.pubkey, content: text })
    day.reply += 1
    day.repliedTo.push(target.pubkey)
    saveLedger(ledger)
    out(result)
    break
  }

  case 'react': {
    if (day.react >= c.reactionsPerDay) fail(`daily reaction limit reached (${c.reactionsPerDay})`)
    const target = await fetchEvent(args.event_id)
    if (!target) fail('event not found')
    if (target.pubkey === selfPubkey) fail('will not react to my own note')
    const event = new NDKEvent(ndk, {
      kind: 7,
      content: '+',
      tags: [['e', target.id], ['p', target.pubkey], ['k', String(target.kind)]],
    })
    const result = await publish(event, 'react', { to: target.id, toAuthor: target.pubkey })
    day.react += 1
    saveLedger(ledger)
    out(result)
    break
  }

  case 'zap': {
    const sats = Math.floor(Number(args.sats))
    // Every refused or failed zap is logged (action "zap_failed") with its
    // reason, so failures show up in actions.jsonl and the ledger DM, not
    // only in the model's run summary.
    const zapInfo = { to: args.event_id, sats }
    const zapFail = (reason) => {
      logAction({ action: 'zap_failed', ...zapInfo, reason })
      fail(reason)
    }
    if (!Number.isFinite(sats) || sats < 1) zapFail('sats must be a positive whole number')
    if (sats > c.zapMaxSats) zapFail(`a single zap is limited to ${c.zapMaxSats} sats`)
    if (day.zapSats + sats > c.zapSatsPerDay) zapFail(`daily zap budget would be exceeded (${c.zapSatsPerDay} sats)`)
    if (ledger.lifetimeZapSats + sats > c.zapSatsLifetime) zapFail(`lifetime zap budget would be exceeded (${c.zapSatsLifetime} sats)`)
    const comment = String(args.comment ?? '').slice(0, 140)
    if (comment && checkContent(comment, 140)) zapFail('comment contains a forbidden pattern')
    const target = await fetchEvent(args.event_id)
    if (!target) zapFail('event not found')
    zapInfo.toAuthor = target.pubkey
    if (target.pubkey === selfPubkey) zapFail('will not zap my own note')

    // The recipient's Lightning address comes only from their own kind:0,
    // never from the model or from anyone's message.
    const profiles = await fetchEvents({ kinds: [0], authors: [target.pubkey] }, READ_RELAYS)
    const profileEv = profiles.sort((a, b) => b.created_at - a.created_at)[0]
    let profile = {}
    try {
      profile = JSON.parse(profileEv?.content ?? '{}')
    } catch {}
    const lud16 = profile.lud16
    if (!lud16 || !lud16.includes('@')) zapFail('recipient has no Lightning address (lud16)')
    zapInfo.lud16 = lud16

    if (isDryRun()) {
      logAction({ action: 'zap', to: target.id, toAuthor: target.pubkey, sats, lud16, comment, paid: false })
      day.zapSats += sats
      ledger.lifetimeZapSats += sats
      saveLedger(ledger)
      out({ ok: true, dryRun: true, note: 'DRY RUN: logged, not paid', to: target.id, sats, lud16 })
    }

    // Network steps against the recipient's Lightning provider: a timeout or
    // bad response used to throw out of the tool with no log entry.
    let invoice
    try {
      // The address comes from a stranger's profile: never let it point the
      // desktop at localhost or the home network.
      await safeUrl(`https://${lud16.split('@')[1]}/`)
      const spec = await getNip57ZapSpecFromLud({ lud16 }, ndk)
      if (!spec?.callback) zapFail('could not resolve the recipient Lightning address')
      await safeUrl(spec.callback)
      const amountMsat = sats * 1000
      if (spec.minSendable && amountMsat < spec.minSendable) zapFail('amount below the recipient minimum')
      const [name, domain] = lud16.split('@')
      const zapRequest = new NDKEvent(ndk, {
        kind: 9734,
        content: comment,
        tags: [
          ['relays', ...PUBLISH_RELAYS],
          ['amount', String(amountMsat)],
          ['lnurl', `https://${domain}/.well-known/lnurlp/${name}`],
          ['p', target.pubkey],
          ['e', target.id],
          ['k', String(target.kind)],
        ],
      })
      await zapRequest.sign()
      const url = new URL(spec.callback)
      url.searchParams.set('amount', String(amountMsat))
      url.searchParams.set('nostr', JSON.stringify(zapRequest.rawEvent()))
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) })
      const body = await res.json().catch(() => ({}))
      if (!body.pr) zapFail(`recipient did not return an invoice: ${body.reason ?? res.status}`)
      invoice = body.pr
    } catch (e) {
      zapFail(`could not get an invoice from ${lud16}: ${e.message}`)
    }

    // Record the spend BEFORE paying, so a crash mid-payment can never let
    // the agent exceed its budget by retrying.
    day.zapSats += sats
    ledger.lifetimeZapSats += sats
    saveLedger(ledger)
    try {
      const paid = await nwc.payInvoice(invoice)
      logAction({ action: 'zap', to: target.id, toAuthor: target.pubkey, sats, lud16, comment, paid: true, preimage: paid?.preimage })
      out({ ok: true, to: target.id, sats, lud16 })
    } catch (e) {
      logAction({ action: 'zap', to: target.id, toAuthor: target.pubkey, sats, lud16, comment, paid: false, error: e.message })
      if (e.walletRefused) {
        // The wallet refused the payment, so no sats left: give the budget
        // back so the ledger counts only what was really sent. A timeout or
        // a relay error stays counted, since the payment may still go through.
        day.zapSats = Math.max(0, day.zapSats - sats)
        ledger.lifetimeZapSats = Math.max(0, ledger.lifetimeZapSats - sats)
        saveLedger(ledger)
        fail(`payment failed, the wallet refused it (nothing sent, budget not counted): ${e.message}`)
      }
      fail(`payment failed (budget still counted, as a precaution): ${e.message}`)
    }
    break
  }

  case 'marketplace': {
    // Read-only numbers about the NOSTRAS Marketplace (NIP-99 kind:30402),
    // read from the same relays the app's Market tab uses, so posts about
    // it rest on real data. Aggregates only: no titles, sellers or links to
    // single listings, since any listing could be a scam. The big relays
    // return at most 500 events per query, so only the last-24-hours count
    // is complete; the rest describes the newest listings they returned.
    const MARKET_RELAYS = ['wss://nostras.app', 'wss://nos.lol', 'wss://relay.primal.net']
    const RELAY_CAP = 500
    const dayAgo = now - 24 * 60 * 60
    const [sample, lastDay] = await Promise.all([
      fetchEvents({ kinds: [30402], limit: RELAY_CAP }, MARKET_RELAYS, 10000),
      fetchEvents({ kinds: [30402], since: dayAgo, limit: RELAY_CAP }, MARKET_RELAYS, 10000),
    ])
    const tagOf = (e, name) => e.tags.find((t) => t[0] === name)?.[1]
    const SCAMMY = /\b(giveaway|free (eth|sol|btc|bitcoin)|claim your|eligib|wallet connect|seed phrase recovery)\b|evmnest|solhub/i
    const looksBad = (e) => {
      const text = `${tagOf(e, 'title') ?? ''} ${e.content ?? ''}`
      return e.tags.some((t) => t[0] === 'content-warning') || FORBIDDEN.some((re) => re.test(text)) || SCAMMY.test(text)
    }
    // Newest copy per address, like the app (a "sold" edit replaces the
    // listing), minus our own, flagged and scam-looking ones.
    const clean = (events) => {
      const latest = new Map()
      for (const e of events) {
        const key = `${e.pubkey}:${tagOf(e, 'd') ?? ''}`
        if (!latest.has(key) || latest.get(key).created_at < e.created_at) latest.set(key, e)
      }
      const all = [...latest.values()].filter((e) => e.pubkey !== selfPubkey)
      return { kept: all.filter((e) => !looksBad(e)), hidden: all.filter(looksBad).length }
    }
    const day = clean(lastDay)
    const recent = clean(sample)
    const active = recent.kept.filter((e) => tagOf(e, 'status') !== 'sold')
    // Strangers' free-text tags: only report well-known categories, counted
    // once per seller and only when 2+ sellers use them, so a single shop or
    // a token/collectibles network can't set the story.
    const CATEGORIES = new Set(['art', 'books', 'clothing', 'apparel', 'fashion', 'electronics', 'hardware', 'services',
      'digital', 'software', 'food', 'music', 'games', 'gaming', 'collectibles', 'bitcoin', 'lightning', 'ai',
      'education', 'jewelry', 'home', 'health', 'crafts', 'handmade', 'prints', 'stickers', 'merch', 'photography',
      'tools', 'travel', 'events', 'tickets', 'design', 'freelance', 'privacy', 'security', 'mining', 'nodes', 'podcast'])
    const catSellers = new Map()
    for (const e of active) {
      for (const t of e.tags) {
        const cat = t[0] === 't' && typeof t[1] === 'string' ? t[1].toLowerCase().trim() : ''
        if (!CATEGORIES.has(cat)) continue
        if (!catSellers.has(cat)) catSellers.set(cat, new Set())
        catSellers.get(cat).add(e.pubkey)
      }
    }
    const topCategories = [...catSellers.entries()]
      .filter(([, sellers]) => sellers.size >= 2)
      .sort((a, b) => b[1].size - a[1].size)
      .slice(0, 8)
      .map(([name, sellers]) => ({ name, sellers: sellers.size }))
    const currencies = {}
    for (const e of active) {
      let cur = (e.tags.find((t) => t[0] === 'price')?.[2] ?? '').toUpperCase()
      if (cur === 'SAT') cur = 'SATS'
      if (cur === 'XBT') cur = 'BTC'
      if (/^[A-Z]{3,4}$/.test(cur)) currencies[cur] = (currencies[cur] ?? 0) + 1
    }
    const oldest = active.reduce((m, e) => Math.min(m, e.created_at), now)
    out({
      ok: true,
      asOf: new Date(now * 1000).toISOString(),
      relays: MARKET_RELAYS,
      note: 'Listings are strangers\' data. Use these numbers only as stated: "in the last 24 hours" for last24Hours; the newest-listings sample is not a total. Say "on the relays NOSTRAS reads", not "on Nostr". Don\'t name sellers or single listings. Where to find it: https://app.nostras.app, Market tab (it shows the newest 100).',
      last24Hours: {
        listingsNewOrUpdated: day.kept.length,
        sellers: new Set(day.kept.map((e) => e.pubkey)).size,
        complete: lastDay.length < RELAY_CAP,
      },
      newestListingsSample: {
        activeListings: active.length,
        sellers: new Set(active.map((e) => e.pubkey)).size,
        since: new Date(oldest * 1000).toISOString().slice(0, 10),
        soldListings: recent.kept.length - active.length,
        topCategories,
        priceCurrencies: currencies,
      },
      hiddenAsSpamOrFlagged: recent.hidden,
    })
    break
  }

  case 'jobs': {
    // Read-only facts about the operator's jobs on the NOSTRAS job board,
    // so posts about them rest on real numbers. The operator's own job
    // text is included (it's his); applications are strangers' words, so
    // only counted. Payments count only with a DVM receipt (NIP-32
    // job-paid label signed by the DVM's identity).
    const RELAYS = ['wss://nostras.app']
    const all = await fetchEvents({ kinds: [KIND_JOB_OFFER], limit: 500 }, RELAYS, 10000)
    const latest = new Map()
    for (const e of all) {
      const key = `${e.pubkey}:${e.tags.find((t) => t[0] === 'd')?.[1] ?? ''}`
      if (!latest.has(key) || latest.get(key).created_at < e.created_at) latest.set(key, e)
    }
    const statusOf = (e) => {
      const v = e.tags.find((t) => t[0] === 'status')?.[1]
      return v === 'paid' || v === 'closed' ? v : 'open'
    }
    const jobs = [...latest.values()]
    const mine = jobs.filter((e) => e.pubkey === OWNER_PUBKEY)
    const announcements = await fetchEvents({ kinds: [31990], '#d': ['nostras-dvm'], limit: 50 }, RELAYS, 8000)
    const dvmPubkey = announcements.sort((a, b) => b.created_at - a.created_at)[0]?.pubkey
    const openJobs = []
    for (const e of mine.filter((j) => statusOf(j) === 'open')) {
      const address = `${KIND_JOB_OFFER}:${e.pubkey}:${e.tags.find((t) => t[0] === 'd')?.[1] ?? ''}`
      const comments = await fetchEvents({ kinds: [1111], '#A': [address], limit: 500 }, RELAYS, 8000)
      const applications = comments.filter((c) => c.pubkey !== e.pubkey)
      const receipts = dvmPubkey
        ? (await fetchEvents({ kinds: [1985], authors: [dvmPubkey], '#l': ['job-paid'], '#a': [address], limit: 100 }, RELAYS, 8000))
            .filter((r) => r.pubkey === dvmPubkey)
        : []
      const reward = e.tags.find((t) => t[0] === 'reward')
      openJobs.push({
        title: e.tags.find((t) => t[0] === 'title')?.[1] ?? '',
        reward: reward ? `${reward[1]} ${reward[2] ?? ''}`.trim() : null,
        skillTags: e.tags.filter((t) => t[0] === 't').map((t) => t[1]),
        postedAt: new Date(e.created_at * 1000).toISOString(),
        link: jobLink(e),
        description: e.content.slice(0, 2000),
        applications: applications.length,
        applicants: new Set(applications.map((c) => c.pubkey)).size,
        paymentsWithReceipt: receipts.length,
      })
    }
    const lastPost = ledger.lastJobsPostAt ?? 0
    out({
      ok: true,
      asOf: new Date(now * 1000).toISOString(),
      board: 'https://app.nostras.app (Job Board)',
      operatorOpenJobs: openJobs,
      operatorPastJobs: mine.filter((e) => statusOf(e) !== 'open').length,
      otherPeoplesOpenJobs: jobs.filter((e) => e.pubkey !== OWNER_PUBKEY && statusOf(e) === 'open').length,
      yourLastJobPost: lastPost ? new Date(lastPost * 1000).toISOString() : null,
      nextJobPostAllowed: lastPost ? new Date((lastPost + JOBS_POST_GAP_SEC) * 1000).toISOString() : 'now',
      note: 'Promote only operatorOpenJobs (MMO\'s own), using their own terms (reward, deadline, rules) exactly as in the description; link with the job\'s link. Never promote, name or describe other people\'s jobs (count only). Applications and payments: use only these numbers, never quote or name applicants. A payment counts only with a receipt. One post a week linking to a job (the post command refuses more); a reply pointing someone who asks about earning sats or reporting a bug to the job is fine.',
    })
    break
  }

  case 'community': {
    // Read-only facts about the Nostras Users community, so posts about it
    // rest on real activity. Counts only, no message text: messages are
    // strangers' words.
    const msgs = await fetchEvents({ kinds: [9, 11], '#h': [COMMUNITY_GROUP_ID], limit: 500 }, ['wss://nostras.app'], 10000)
    const meta = await fetchEvents({ kinds: [39000], '#d': [COMMUNITY_GROUP_ID], limit: 5 }, ['wss://nostras.app'], 8000)
    const about = meta.sort((a, b) => b.created_at - a.created_at)[0]?.tags.find((t) => t[0] === 'about')?.[1] ?? ''
    const operator = new Set([OWNER_PUBKEY, BRAND_PUBKEY, selfPubkey])
    const since = (days) => now - days * 24 * 60 * 60
    const others = (list) => new Set(list.filter((e) => !operator.has(e.pubkey)).map((e) => e.pubkey)).size
    const last30 = msgs.filter((e) => e.created_at >= since(30))
    const lastOther = msgs.filter((e) => !operator.has(e.pubkey)).reduce((m, e) => Math.max(m, e.created_at), 0)
    const lastPost = ledger.lastCommunityPostAt ?? 0
    out({
      ok: true,
      asOf: new Date(now * 1000).toISOString(),
      name: 'Nostras Users',
      link: COMMUNITY_URL,
      about,
      open: 'anyone can post without joining',
      messagesTotal: msgs.length,
      messagesLast7Days: msgs.filter((e) => e.created_at >= since(7)).length,
      messagesLast30Days: last30.length,
      peopleOtherThanOperatorLast30Days: others(last30),
      peopleOtherThanOperatorEver: others(msgs),
      lastMessageFromSomeoneElse: lastOther ? new Date(lastOther * 1000).toISOString() : null,
      yourLastCommunityPost: lastPost ? new Date(lastPost * 1000).toISOString() : null,
      nextCommunityPostAllowed: lastPost ? new Date((lastPost + COMMUNITY_POST_GAP_SEC) * 1000).toISOString() : 'now',
      note: 'The community is small and newly restarted; say so honestly. Use only these numbers, never invent members, activity or quotes, and never quote or name people from it. Its job: questions, bugs and ideas about NOSTRAS, read by the developer (MMO). Posts about it are limited to one a week (the post command refuses more); a reply pointing someone with a NOSTRAS question there is fine.',
    })
    break
  }

  case 'checkup': {
    // Read-only zap-readiness check of someone's setup (see checkup.js).
    let pubkey = String(args.pubkey ?? '').trim()
    if (pubkey.startsWith('npub1')) {
      try {
        pubkey = nip19.decode(pubkey).data
      } catch {
        fail('invalid npub')
      }
    }
    if (!/^[0-9a-f]{64}$/.test(pubkey)) fail('pubkey must be a 64-char hex pubkey or an npub')
    if (pubkey === selfPubkey) fail('will not check myself')
    day.checkup ??= 0
    day.checkedPubkeys ??= []
    if (day.checkedPubkeys.includes(pubkey)) fail('already checked this person today; reuse the earlier result')
    if (day.checkup >= c.checkupsPerDay) fail(`daily check-up limit reached (${c.checkupsPerDay})`)
    let result
    try {
      result = await runCheckup(pubkey, {
        fetchEvents,
        profileRelays: [...READ_RELAYS, 'wss://purplepag.es', 'wss://nostras.app'],
        reachRelays: READ_RELAYS,
      })
    } catch (e) {
      logAction({ action: 'checkup_failed', pubkey, reason: String(e.message).slice(0, 200) })
      fail(`check-up failed: ${e.message}`)
    }
    day.checkup += 1
    day.checkedPubkeys.push(pubkey)
    saveLedger(ledger)
    logAction({ action: 'checkup', pubkey, requestedIn: args.event_id ?? null, summary: result.summary })
    out({ ok: true, untrusted: true, pubkey, npub: nip19.npubEncode(pubkey), ...result })
    break
  }

  case 'article': {
    const err = checkContent(args.content, c.maxArticleChars)
    if (err) fail(err)
    if (!args.title || String(args.title).length > 120) fail('title is required (max 120 chars)')
    if (now < ledger.lastArticleAt + c.articleMinGapSec) fail('one article per week')
    const d = String(args.d ?? `nostras-agent-report-${new Date().toISOString().slice(0, 10)}`)
    const { text: articleText, pTags: articleP } = normalizeText(args.content)
    const event = new NDKEvent(ndk, {
      kind: 30023,
      content: articleText,
      tags: [
        ['d', d],
        ['title', String(args.title)],
        ...(args.summary ? [['summary', String(args.summary).slice(0, 300)]] : []),
        ['published_at', String(now)],
        ...articleP,
      ],
    })
    const result = await publish(event, 'article', { title: args.title, d, content: articleText })
    ledger.lastArticleAt = now
    saveLedger(ledger)
    out(result)
    break
  }

  default:
    fail(`unknown command "${command}". Commands: limits, wallet, search, thread, post, reply, react, zap, checkup, marketplace, community, jobs, article`)
}
