// Starter follows (2026-12-06): who a brand-new account is offered on its
// empty Following tab, so it isn't a dead end. The newcomer test found new
// users landing on "You're not following anyone yet" with no one to follow;
// other clients offer follow packs.
//
// Picked by MMO from a draft: each account verified (NIP-05 or well-known
// pubkey) and checked for recent notes on the relays NOSTRAS reads. Keep
// it short, keep the reasons true, and re-check activity now and then.
export type StarterFollow = { pubkey: string; why: string }

export const STARTER_FOLLOWS: StarterFollow[] = [
  {
    pubkey: 'ce0c1a81ad82e6456e54c37e66f5312535667d03556d0c415237969d5e461eac',
    why: "NOSTRAS's own account: tips and new features",
  },
  {
    pubkey: '0da1a169a4e684d0b0ac1a370871575e4b8f3c56c8a7411b9ff7f27aea6c90e7',
    why: 'Builds NOSTRAS',
  },
  {
    pubkey: '3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d',
    why: 'Created Nostr',
  },
  {
    pubkey: '460c25e682fda7832b52d1f22d3d22b3176d972f60dcdc3212ed8c92ef85065c',
    why: 'Builds Amethyst, writes many NIPs',
  },
  {
    pubkey: '32e1827635450ebb3c5a7d12c1f8e7b2b514439ac10a67eef3d9fd9c5c68e245',
    why: 'Builds Damus',
  },
  {
    pubkey: '6e468422dfb74a5738702a8823b9b28168abab8655faacb6853cd0ee15deee93',
    why: 'Writes about Bitcoin and Nostr',
  },
  {
    pubkey: '0461fcbecc4c3374439932d6b8f11269ccdb7cc973ad7a50ae362db135a474dd',
    why: 'Builds Ditto and NostrHub',
  },
  {
    pubkey: 'fa984bd7dbb282f07e16e7ae87b26a2a7b9b90b7246a44771f0cf5ae58018f52',
    why: 'Builds NDK, the toolkit behind many clients',
  },
  {
    pubkey: '97c70a44366a6535c145b333f973ea86dfdc2d7a99da618c40c64705ad98e322',
    why: 'Builds Coracle and Nostr groups',
  },
  {
    pubkey: '50d94fc2d8580c682b071a542f8b1e31a200b0508bab95a33bef0855df281d63',
    why: 'Created Cashu (Bitcoin ecash)',
  },
]
