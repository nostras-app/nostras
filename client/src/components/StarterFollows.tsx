import { useProfile } from '../hooks/useProfile'
import { viewProfile } from '../lib/navigation'
import { isSecureImageUrl } from '../lib/parseContent'
import { STARTER_FOLLOWS, type StarterFollow } from '../lib/starterFollows'

// Shown on an empty Following tab (Feed.tsx). Takes Feed's own useFollowing
// state and actions, so following someone here updates the feed at once
// (a second useFollowing instance would keep its own, stale copy).

function StarterRow({
  item,
  following,
  disabled,
  onToggle,
}: {
  item: StarterFollow
  following: boolean
  disabled: boolean
  onToggle: (pubkey: string) => void
}) {
  const profile = useProfile(item.pubkey)
  const label = profile?.displayName || profile?.name || `${item.pubkey.slice(0, 12)}…`

  return (
    <li className="follow-list-row starter-follow-row">
      <button
        type="button"
        className="feed-item-avatar-btn"
        onClick={() => viewProfile(item.pubkey)}
        title={`View ${label}'s profile`}
      >
        {isSecureImageUrl(profile?.picture) ? (
          <img className="avatar" src={profile.picture} alt="" />
        ) : (
          <span className="avatar-fallback">{label.charAt(0)}</span>
        )}
      </button>
      <button
        type="button"
        className="feed-item-name-btn follow-list-name-btn starter-follow-text"
        onClick={() => viewProfile(item.pubkey)}
      >
        <span className="feed-item-name">{label}</span>
        <span className="starter-follow-why">{item.why}</span>
      </button>
      <button
        type="button"
        className={`btn btn-sm ${following ? 'btn-secondary' : 'btn-primary'}`}
        onClick={() => onToggle(item.pubkey)}
        disabled={disabled}
      >
        {following ? 'Following' : 'Follow'}
      </button>
    </li>
  )
}

export function StarterFollows({
  isFollowing,
  toggle,
  followMany,
  loading,
  busy,
  error,
  selfPubkey,
}: {
  isFollowing: (pubkey: string) => boolean
  toggle: (pubkey: string) => void
  followMany: (pubkeys: string[]) => void
  loading: boolean
  busy: string | null
  error: string | null
  selfPubkey?: string
}) {
  const items = STARTER_FOLLOWS.filter((s) => s.pubkey !== selfPubkey)
  const notYet = items.filter((s) => !isFollowing(s.pubkey)).map((s) => s.pubkey)
  const disabled = loading || busy !== null

  return (
    <div className="card starter-follows">
      <div className="starter-follows-header">
        <div>
          <p className="starter-follows-title">New here? Start with a few people</p>
          <p className="feed-empty-hint">
            {loading ? 'Checking your follow list…' : 'Their notes will show up in Following. You can unfollow anytime.'}
          </p>
        </div>
        {notYet.length > 1 && (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => followMany(notYet)}
            disabled={disabled}
          >
            {busy === 'many' ? 'Following…' : 'Follow all'}
          </button>
        )}
      </div>
      {error && <p className="alert-error">{error}</p>}
      <ul className="follow-list">
        {items.map((item) => (
          <StarterRow
            key={item.pubkey}
            item={item}
            following={isFollowing(item.pubkey)}
            disabled={disabled}
            onToggle={toggle}
          />
        ))}
      </ul>
    </div>
  )
}
