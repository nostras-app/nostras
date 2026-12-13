// NIP-72 boards the operator keeps out of the Boards list (2026-12-13).
// Ranking by activity put whatever was busiest at the top, and ordering
// is an editorial choice even in a trust-neutral client. These boards are
// not blocked: they still show when someone searches for them, and links
// to them still open. Add an entry only with the operator's decision, and
// say why.
export const HIDDEN_BOARD_ADDRESSES: ReadonlySet<string> = new Set([
  // "🇧🇷BRASIL": description mocks Brazilians with monkey emojis.
  '34550:9e4a52746bea8a034e017c201d60339836b77cf865bf99a7104293d9af8c4bc4:🇧🇷BRASIL',
  // "ManosphereBrasil": manosphere memes ("misandric society").
  '34550:f0c48da9ec2dd35daaf9dffbca2459093b373697888d87bace078913c2283f01:ManosphereBrasil',
])
