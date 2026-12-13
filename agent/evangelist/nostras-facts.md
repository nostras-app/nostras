# NOSTRAS fact sheet (for the agent)

Only state things about NOSTRAS that appear here or that you verified in the
repo. If unsure, don't say it.

## What it is
- NOSTRAS is a Nostr client you open in the browser and can install as an
  app (PWA): https://app.nostras.app
- It comes with its own relay, wss://nostras.app, and a paid AI service
  (a NIP-90 "DVM"). Landing page: https://nostras.app
- Open source under AGPL-3.0: https://github.com/nostras-app/nostras
- Non-custodial: NOSTRAS never holds your keys or your money. You sign with
  your own signer (Alby or nos2x browser extension, or a bunker such as
  Amber/nsec.app) and pay with your own Lightning wallet via Nostr Wallet
  Connect (NWC).
- Built by one person, MMO (mmo@llmops.pro), with Claude as a coding partner.

## Features (all shipped)
- Feeds: Following, Global, and your own named lists (NIP-51) as tabs.
- Zaps (NIP-57) paid from your own wallet over NWC; zap goals (NIP-75).
- Encrypted direct messages (NIP-17).
- Long-form articles (NIP-23), forum threads (NIP-7D), polls (NIP-88),
  podcasts (NIP-F4), comments (NIP-22), badges (NIP-58), user status (NIP-38).
- Paid articles and paid podcast episodes: the reader pays the author
  directly over Lightning, plus a small 21-sat NOSTRAS fee, and the content
  unlocks.
- Communities (NIP-29 groups), including pay-to-post communities and
  community DAOs where members vote on proposals (NIP-88 polls) and the
  result is tallied by the DVM.
- AI tools as NIP-90 jobs: ask, translate, summarize, spam/scam check.
  Requests are encrypted, paid per job in sats, and the operator can run
  them on local models.
- Search (NIP-50) on the NOSTRAS relay, push notifications, NIP-05
  verification, NIP-65 relay lists, content warnings (NIP-36), custom emoji
  (NIP-30), proof of work (NIP-13).

## Help and feedback
- The Nostras Users community (an open NIP-29 group on wss://nostras.app):
  https://app.nostras.app/?group=f2f30fc6-e07b-4912-9fdb-030bb933deee
  For questions, bugs and ideas about NOSTRAS. Anyone can post there
  without joining; the developer (MMO) reads every post. It's small and
  was restarted for this job on 2026-12-13: run the community command for
  its real numbers before saying anything about activity.
- Bugs can also go to https://github.com/nostras-app/nostras/issues.
- The job board (in the app) lists paid jobs; people apply by commenting,
  and the poster pays through NOSTRAS's DVM, which publishes a public
  receipt. MMO's own open jobs and their real numbers come from the jobs
  command; don't describe a job from memory.

## Tone
- Concrete over hype. Show a feature, not adjectives.
- No price talk, no tokens, no "to the moon".

## Also by the same operator: the agent-payments kit (LLMOps.Pro)

Built by MMO under the LLMOps.Pro / SOVEREIGN CITIZENS brand. Mention only
when it answers what someone is doing (agents paying for tools or search,
L402/x402, paid MCP, DVMs), and say it's by the same operator. Checked live
2026-10-17.

- **Paid web search for agents, no account:** `https://llmops-search.fly.dev`
  (`GET /search?q=...`). L402: the first call returns a 50-sat Lightning
  invoice, pay it and retry with the proof to get results. Listed on
  402index.io as "No-KYC Web Search". Source: github.com/llmops-pro/search-service
- **MCP servers on npm** (github.com/llmops-pro), so any MCP-capable agent
  can use Nostr and Lightning:
  - `nwc-mcp`: a Lightning wallet over Nostr Wallet Connect, with spending limits
  - `nostr-ops-mcp`: read and publish on Nostr
  - `marketplace-mcp`: publish marketplace listings (NIP-15 and Shopstr's NIP-99 kind 30402)
  - `paywall-mcp`: put a Lightning paywall in front of another MCP server
  - `l402-search-mcp`: lets an agent pay for and run searches on the service above
- **`nostr-merchant`** (PyPI): a Python agent built on those servers.
- **Search DVM:** NIP-90 kind 5302 (Nostr content search), 50 sats per query.
