import { setActiveView } from '../lib/navigation'
import {
  rememberCommunityTab,
  setCommunitySearch,
  useCommunitySearch,
  type CommunityTab,
} from '../lib/communityTabs'

// Header shared by the Groups (NIP-29) and Boards (NIP-72) tabs: the same
// tab style as Home's feed tabs, plus one search box that filters
// whichever tab is open. Filtering is local (already-loaded lists), so
// nothing is sent anywhere.
export function CommunityTabs({ active }: { active: CommunityTab }) {
  const search = useCommunitySearch()

  function open(tab: CommunityTab) {
    rememberCommunityTab(tab)
    setActiveView(tab)
  }

  return (
    <div className="community-tabs-header">
      <div className="feed-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={active === 'communities'}
          className={`feed-tab${active === 'communities' ? ' feed-tab-active' : ''}`}
          onClick={() => open('communities')}
        >
          Groups
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={active === 'boards'}
          className={`feed-tab${active === 'boards' ? ' feed-tab-active' : ''}`}
          onClick={() => open('boards')}
        >
          Boards
        </button>
      </div>
      <input
        className="input"
        type="search"
        value={search}
        onChange={(e) => setCommunitySearch(e.target.value)}
        placeholder={active === 'boards' ? 'Search boards…' : 'Search groups…'}
        aria-label={active === 'boards' ? 'Search boards' : 'Search groups'}
      />
    </div>
  )
}

// "Nothing here, try the other tab" line for an empty search result.
export function OtherTabHint({ other, search }: { other: CommunityTab; search: string }) {
  return (
    <p className="feed-empty-hint">
      No {other === 'boards' ? 'groups' : 'boards'} match "{search.trim()}".{' '}
      <button
        type="button"
        className="link-btn"
        onClick={() => {
          rememberCommunityTab(other)
          setActiveView(other)
        }}
      >
        Try {other === 'boards' ? 'Boards' : 'Groups'}
      </button>
    </p>
  )
}
