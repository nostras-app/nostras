// Help-request watcher. Started every 5 minutes by a systemd timer; no LLM.
// Fetches the notes published since its last check, keeps the ones that
// look like a real person asking for help with something the agent can
// check or answer (zaps not arriving, DMs not working, notes not showing,
// NIP-05, choosing a client, or "check me" to the agent), queues them in
// state/help-queue.jsonl, and starts an evangelist run when there is a new
// one. Claude only runs when there is someone to help.
//
// A short bounded check per tick instead of a long-lived subscription: long
// NDK relay pools go stale (NOSTR/CLAUDE.md gotchas), and a fresh process
// every 5 minutes can't.
//
// Limits on triggered runs (in code): AGENT_WATCH_MAX_RUNS_PER_DAY (default
// 6), AGENT_WATCH_MIN_GAP_MIN between them (default 30), never while the
// owner has paused the agent; the evangelist's own daily cost cap still
// applies to every run. AGENT_WATCH_NO_TRIGGER=1 queues without starting
// runs (testing).
import { WebSocket } from 'ws'
globalThis.WebSocket = WebSocket
process.env.NOSTR_AGENT_QUIET = '1'

import path from 'node:path'
import { readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { NDKRelaySet } from '@nostr-dev-kit/ndk'
import { loadEnvFile } from '../src/env.js'
import { AGENT_DIR, STATE_DIR, READ_RELAYS, today } from './config.js'

loadEnvFile(path.join(AGENT_DIR, 'agent.env'))

const { loadOrCreateIdentity } = await import('../src/identity.js')
const { buildNdk } = await import('../src/ndkClient.js')
const { isPaused } = await import('../src/state.js')
const { isNoise } = await import('./growthInputs.js')
const { HELP_QUEUE, readHelpQueue } = await import('./helpQueue.js')

const WATCH_STATE = path.join(STATE_DIR, 'watcher.json')
const MAX_RUNS_PER_DAY = Number(process.env.AGENT_WATCH_MAX_RUNS_PER_DAY || '6')
const MIN_GAP_SEC = Number(process.env.AGENT_WATCH_MIN_GAP_MIN || '30') * 60
const FIRST_LOOKBACK_SEC = 15 * 60
const MAX_LOOKBACK_SEC = 60 * 60

// Patterns for real help requests. Each needs the problem shape, not just
// the topic word, so "zaps are great" doesn't match "zaps don't arrive".
const NEG = String.raw`(?:\bnot\b|n't\b|\bnever\b|\bno longer\b|\bstopped\b|\bfail(?:s|ed|ing)?\b)`
const CLIENT = String.raw`\b(?:nostr (?:clients?|apps?)|clients?)\b`
const CATEGORIES = [
  ['zaps', [
    new RegExp(String.raw`\b(?:zaps?|sats|tips?)\b[^.?!\n]{0,40}${NEG}[^.?!\n]{0,30}\b(?:arriv|receiv|work|show|com(?:e|ing) through|land|go(?:ing)? through)`, 'i'),
    new RegExp(String.raw`\b(?:can't|cannot|can not|unable to|couldn't)\b[^.?!\n]{0,20}\b(?:receive|get|accept)\b[^.?!\n]{0,15}\bzaps?\b`, 'i'),
    new RegExp(String.raw`\b(?:lightning address|ln address|lud16|lnurl)\b[^.?!\n]{0,40}\b(?:broken|not working|doesn't work|invalid|error|wrong|fail)`, 'i'),
    new RegExp(String.raw`\bzaps?\b[^.?!\n]{0,10}\b(?:fail(?:s|ed|ing)?|error)\b`, 'i'),
  ]],
  ['dms', [
    new RegExp(String.raw`\b(?:dms?|direct messages?|private messages?)\b[^.?!\n]{0,40}${NEG}[^.?!\n]{0,30}\b(?:arriv|receiv|work|show|deliver|see|load|decrypt)`, 'i'),
    new RegExp(String.raw`\b(?:can't|cannot|unable to)\b[^.?!\n]{0,20}\b(?:see|read|receive|decrypt)\b[^.?!\n]{0,15}\b(?:dms?|messages)\b`, 'i'),
  ]],
  ['reach', [
    new RegExp(String.raw`\b(?:nobody|no one|noone)\b[^.?!\n]{0,20}\b(?:can|could|sees?|finds?)\b[^.?!\n]{0,20}\bmy (?:notes?|posts?)`, 'i'),
    new RegExp(String.raw`\b(?:people|followers?)\b[^.?!\n]{0,30}\b(?:can't|cannot|don't|doesn't|do not)\b[^.?!\n]{0,15}\b(?:see|find)\b[^.?!\n]{0,20}\bmy (?:notes?|posts?)`, 'i'),
    new RegExp(String.raw`\bmy (?:notes?|posts?|replies)\b[^.?!\n]{0,30}\b(?:aren't|are not|don't|do not|never|not)\b[^.?!\n]{0,20}\b(?:show|appear|load|visible|propagat)`, 'i'),
  ]],
  ['nip05', [
    new RegExp(String.raw`\bnip-?05\b[^.?!\n]{0,40}\b(?:not|n't|fail|invalid|error|broken|verif|unverified)`, 'i'),
  ]],
  // Someone choosing a Nostr client, not any sentence with "app" and a
  // question mark: the looser pattern caught news headlines, product
  // roadmaps and "what app is that?" (6 of 8 hits, 2026-11-28 to 12-02).
  ['client', [
    new RegExp(String.raw`\b(?:which|what)\b[^.?!\n]{0,20}${CLIENT}[^.?!\n]{0,30}\b(?:recommend|suggest|should i (?:use|try|get|pick)|do (?:you|y'all|people|most people) use|(?:is|are) (?:the )?(?:best|good)|for (?:nostr|ios|iphone|android|desktop|mac|macos|windows|linux|beginners?|newbies?|a beginner))[^.?!\n]{0,30}\?`, 'i'),
    new RegExp(String.raw`\b(?:best|good|recommended)\b[^.?!\n]{0,10}${CLIENT}[^.?!\n]{0,10}\bfor\b[^.?!\n]{0,30}\?`, 'i'),
    new RegExp(String.raw`\b(?:recommend|suggest)\b[^.?!\n]{0,15}\b(?:a|any|some|me a|me an|your)\b[^.?!\n]{0,10}${CLIENT}`, 'i'),
  ]],
]
// A help request reads like one: a question, or asking for help.
const ASKING = /\?|\b(?:help|anyone know|any idea|how do i|how can i|why (?:do|does|don't|doesn't|can't|is|are))\b/i

export function classify(content) {
  const c = String(content ?? '')
  // Long posts are articles and analyses, not someone stuck.
  if (c.length < 15 || c.length > 800) return null
  // The problem and the asking must be in the same sentence or next to each
  // other: "zaps not counted ... Which amounts?" in a data post isn't a
  // request for help (seen live, 2026-11-28).
  const sentences = c.split(/(?<=[.!?\n])\s+/).filter(Boolean)
  for (let i = 0; i < sentences.length; i++) {
    const near = sentences.slice(Math.max(0, i - 1), i + 2).join(' ')
    if (!ASKING.test(sentences[i]) && !ASKING.test(near)) continue
    for (const [name, patterns] of CATEGORIES) {
      if (patterns.some((re) => re.test(sentences[i]))) {
        if (ASKING.test(sentences[i]) || ASKING.test(sentences[i + 1] ?? '')) return name
      }
    }
  }
  return null
}

function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

function fetchEvents(ndk, filter, relays, timeoutMs = 10000) {
  return new Promise((resolve) => {
    const seen = new Map()
    const sub = ndk.subscribe(filter, { closeOnEose: true, relaySet: NDKRelaySet.fromRelayUrls(relays, ndk) })
    const done = () => {
      sub.stop()
      resolve([...seen.values()])
    }
    const t = setTimeout(done, timeoutMs)
    sub.on('event', (e) => seen.set(e.id, e))
    sub.on('eose', () => {
      clearTimeout(t)
      done()
    })
  })
}

async function main() {
  mkdirSync(STATE_DIR, { recursive: true })
  const now = Math.floor(Date.now() / 1000)
  const st = readJson(WATCH_STATE, {})
  const since = Math.max(now - MAX_LOOKBACK_SEC, st.lastCheckAt ? st.lastCheckAt - 60 : now - FIRST_LOOKBACK_SEC)

  const signer = loadOrCreateIdentity()
  const ndk = buildNdk(signer)
  await ndk.connect(8000).catch(() => {})
  const self = signer.pubkey

  // Not damus: it rate-limits this machine's IP (HTTP 503 on every
  // connection, 2026-11-28), and a fetch every 5 minutes adds to that.
  // primal, nos.lol and nostras.app carry most of the same notes.
  const relays = [...READ_RELAYS.filter((r) => !r.includes('relay.damus.io')), 'wss://nostras.app']
  const [global, mentions] = await Promise.all([
    fetchEvents(ndk, { kinds: [1], since, limit: 500 }, relays),
    fetchEvents(ndk, { kinds: [1], '#p': [self], since, limit: 100 }, relays),
  ])

  const queue = readHelpQueue()
  const known = new Set(queue.map((q) => q.id))
  // One queued request per author per day is plenty.
  const authorsToday = new Set(queue.filter((q) => q.queuedAt >= now - 86400).map((q) => q.author))
  const mentionIds = new Set(mentions.map((e) => e.id))
  const fresh = []
  for (const e of [...mentions, ...global]) {
    if (known.has(e.id) || e.pubkey === self || authorsToday.has(e.pubkey)) continue
    if (isNoise(e.pubkey, e.content)) continue
    const mentioned = mentionIds.has(e.id)
    // "check me" (and similar) addressed to the agent.
    const checkRequest = mentioned && /\bcheck\b/i.test(e.content ?? '')
    const category = checkRequest ? 'checkup' : classify(e.content)
    if (!category) continue
    known.add(e.id)
    authorsToday.add(e.pubkey)
    fresh.push({
      id: e.id,
      author: e.pubkey,
      created_at: e.created_at,
      category,
      mentioned,
      content: String(e.content ?? '').replace(/\s+/g, ' ').slice(0, 600),
      queuedAt: now,
    })
  }
  for (const item of fresh) appendFileSync(HELP_QUEUE, JSON.stringify(item) + '\n')

  // Keep the queue file small: drop entries older than 3 days.
  if (queue.length > 300) {
    const keep = readHelpQueue().filter((q) => q.queuedAt >= now - 3 * 86400)
    writeFileSync(HELP_QUEUE, keep.map((q) => JSON.stringify(q)).join('\n') + (keep.length ? '\n' : ''))
  }

  const d = today()
  if (st.day !== d) {
    st.day = d
    st.runsToday = 0
  }
  let triggered = false
  let why = fresh.length ? '' : 'nothing new'
  if (fresh.length) {
    if (isPaused()) why = 'paused by owner'
    else if (st.runsToday >= MAX_RUNS_PER_DAY) why = `daily limit of ${MAX_RUNS_PER_DAY} triggered runs reached`
    else if (now < (st.lastTriggerAt ?? 0) + MIN_GAP_SEC) why = 'too soon after the last triggered run (queued for the next run)'
    else if (process.env.AGENT_WATCH_NO_TRIGGER === '1') why = 'AGENT_WATCH_NO_TRIGGER=1'
    else {
      const r = spawnSync('systemctl', ['--user', 'start', '--no-block', 'nostras-agent-evangelist.service'], { encoding: 'utf8' })
      triggered = r.status === 0
      why = triggered ? 'started an evangelist run' : `systemctl failed: ${(r.stderr || '').trim().slice(0, 200)}`
      if (triggered) {
        st.runsToday += 1
        st.lastTriggerAt = now
      }
    }
  }
  st.lastCheckAt = now
  writeFileSync(WATCH_STATE, JSON.stringify(st, null, 2))
  console.log(JSON.stringify({
    checked: global.length + mentions.length,
    since,
    queued: fresh.map((f) => ({ id: f.id.slice(0, 12), category: f.category, mentioned: f.mentioned })),
    triggered,
    why,
    runsToday: st.runsToday,
  }))
}

// classify() is exported for testing; importing this file from a test runs
// no check unless it's the script being run.
if (import.meta.url === `file://${process.argv[1]}`) {
  await main().catch((e) => {
    console.error('watcher failed:', e instanceof Error ? e.message : e)
    process.exitCode = 1
  })
  process.exit()
}
