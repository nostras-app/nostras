# NOSTRAS Agent

A Nostr identity run by Claude on the operator's own desktop (never deployed,
never public infrastructure). It has two jobs:

1. **DM daemon**: the operator (MMO) DMs it over NIP-17 to control it or to
   give it coding tasks on this repo. It only takes instructions from MMO.
2. **Evangelist**: on a schedule, it promotes NOSTRAS on Nostr, posts, replies,
   likes and zaps, and tries to grow its own wallet through value for value.
   Full description, limits and rollout: [`EVANGELIST-PLAN.md`](EVANGELIST-PLAN.md).

More background: the DM daemon's original design is in the project
`docs/history/2026-08.md` (the nostr-agent entries) and `../NOSTRAS-AGENT.md`.

## Setup

```sh
cd agent
npm install
cp agent.env.example agent.env   # optional; see the comments inside
node src/index.js                # first boot generates and saves an identity
# Ctrl+C once it logs the new npub
npm run setup-identity           # publishes kind:0 + kind:10050 so DMs can find it
```

Then install the systemd user units (adjust the paths in them first):

```sh
cp systemd/* ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now nostras-agent.service           # DM daemon
systemctl --user enable --now nostras-agent-evangelist.timer  # evangelist schedule
loginctl enable-linger "$USER"   # keep user units running without a login session
```

The evangelist starts in dry run (nothing published or paid) until
`AGENT_DRY_RUN=0` is set in `agent.env`. It needs `AGENT_NWC_URI` for its
wallet; see `agent.env.example` for every setting.

## Product: the zap-readiness check-up

The agent's first service, added 2026-11-28 (`evangelist/checkup.js`).

**Why it exists.** The goal is 100x everything invested in the agent, and
after six weeks of promotional posts it had earned 21 sats. Posts about
features don't give anyone a reason to pay. The idea came from a failed zap:
the agent tried to pay someone and couldn't, because their Lightning address
was broken. That person was losing zaps without knowing it. Plenty of Nostr
users have problems like that they can't see, and the agent can find them
precisely. Telling someone "you've been missing zaps, here's the fix" is
useful to them personally, and it makes a zap back feel natural rather than
like charity. The help is free and always comes first; a zap is optional.
Each check-up is a public reply, so other people see it and ask for theirs.

**What it checks** (read-only, for one pubkey):

| Check | Fails or warns when |
|---|---|
| Profile (kind:0) | not found, or missing name, picture or bio |
| Lightning address (lud16) | missing or invalid; doesn't answer (e.g. 404); the wallet won't issue an invoice; no zap receipts (`allowsNostr`); minimum above 21 sats |
| NIP-05 | doesn't verify for this pubkey (no identifier is only "info") |
| Relay list (NIP-65, kind:10002) | missing, or write relays that don't accept connections (up to 6 tested) |
| DM relays (kind:10050) | missing, so NIP-17 DMs may never arrive |
| Reach | their latest note is missing on damus, primal or nos.lol |

Each failure or warning comes with a plain-language fix. The result is JSON
for the model, which writes a short reply: what's broken and how to fix it
first, what works in one line.

**How it works.**
- The Lightning check fetches `/.well-known/lnurlp/<name>` and then asks the
  wallet's callback for a plain invoice at the minimum amount (no zap
  request). The invoice is decoded to confirm the amount and never paid; it
  just expires.
- Every URL comes from a stranger's profile or relay list, so each request
  first goes through `safeUrl()`: https/wss only, no credentials, no
  localhost or `.local`/`.internal` names, and no address that resolves to
  a private, link-local or CGNAT range (this runs on the operator's
  desktop). Redirects aren't followed, responses are capped at 64 KB, and
  requests time out (8 s HTTP, 5 s WebSocket). The zap path uses the same
  guard.
- Limits, in code: 10 check-ups a day (scaled by `AGENT_CAP_SCALE`), one per
  person per day. Each one is logged to `state/actions.jsonl` as `checkup`
  (with the status of every check), or `checkup_failed`.

**When the agent uses it** (prompt rules in `evangelist/run.js`):
- Someone asks for their own check-up ("check me", "why don't I get
  zaps"). Only the person who asked, never a third party they name.
- The agent's own zap to someone fails because of their Lightning address:
  it may reply once to that note saying it tried to send sats and what's
  broken. Once per person, only after a real zap attempt.
- It introduces the service in one post and mentions it where it fits.

Run one by hand: `node evangelist/tool.js checkup '{"pubkey":"<hex or npub>"}'`
(counts toward the daily limit; set `AGENT_DRY_RUN=1` to use the dry-run
ledger instead).

## Talking to it

DM the agent's npub from the owner's identity (e.g. in NOSTRAS):

| Message | Effect |
|---|---|
| `stop` or `pause` | Stops the evangelist (persists across restarts) |
| `resume` | Lets it run again on the next scheduled slot |
| `status` | Active or paused, live or dry run |
| `ledger` | Last 24 h of actions and Claude cost, invested sats and goal |
| anything else | Runs as a coding task on this repo |

Commands are matched on the whole message and answered without Claude.
Coding tasks run headless Claude Code with full autonomy
(`--permission-mode bypassPermissions`) and keep one conversation across
restarts, so only send tasks you'd be comfortable an unattended agent doing.
That mode never sends payments (prompt rule, the `hooks/deny-payments.sh`
hook, and Claude processes never receive the agent's key or wallet
connection: `src/childEnv.js`).

## Operating

```sh
systemctl --user status nostras-agent.service
systemctl --user restart nostras-agent.service              # after editing agent.env
systemctl --user list-timers nostras-agent-evangelist.timer
systemctl --user start nostras-agent-evangelist.service     # one evangelist run now
systemctl --user stop nostras-agent-evangelist.timer        # stop the schedule
node evangelist/tool.js limits                              # today's usage and limits
node evangelist/tool.js checkup '{"pubkey":"<hex or npub>"}'  # read-only zap-readiness check-up (counts toward its daily limit)
```

| File | What |
|---|---|
| `state/agent.log` | DM daemon log (JSON lines) |
| `state/state.json` | Claude session id, processed DMs, pause flag |
| `state/evangelist.json` | Live evangelist ledger (daily counts, zap totals, cost) |
| `state/actions.jsonl` | Every post, reply, like, zap, check-up and article, plus failed zaps (`zap_failed`) and check-ups (`checkup_failed`) with the reason |
| `state/evangelist-runs.jsonl` | Every evangelist run: summary, cost, BTC price |

`state/` and `agent.env` are gitignored. Deleting `state/state.json` starts a
fresh Claude conversation for DM tasks (and clears the pause flag).

## Layout

| Path | What |
|---|---|
| `src/` | DM daemon: identity, relays, NIP-17 inbox and replies, owner commands, Claude sessions |
| `evangelist/` | Scheduled run, the `tool.js` the model acts through, limits, ledger, goal, wallet client, fact sheet, the check-up (`checkup.js`) |
| `scripts/` | One-off helpers: `setup-identity.js`, `set-profile.js`, `update-profile.js` |
| `systemd/` | Copies of the user units |
| `hooks/` | Payment-deny hook for DM coding tasks |
