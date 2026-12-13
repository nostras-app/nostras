import { useEffect, useState, type ReactNode } from 'react'
import { useActiveUser } from '../hooks/useActiveUser'
import { useProfile } from '../hooks/useProfile'
import { isSecureImageUrl } from '../lib/parseContent'
import { lastCommunityTab } from '../lib/communityTabs'
import type { View } from './NavRail'
import {
  HomeIcon,
  BellIcon,
  MessageSquareIcon,
  SearchIcon,
  UserIcon,
  UsersIcon,
  BookmarkIcon,
  SparklesIcon,
  SettingsIcon,
  InfoIcon,
  PencilIcon,
  StoreIcon,
  WalletIcon,
  BriefcaseIcon,
  MoreIcon,
} from './icons'

// Phone navigation (2026-12-06). Below 640 px the NavRail's column of 15
// unlabelled icons is hidden (App.css) and this takes over: five labelled
// tabs at the bottom, where thumbs reach, a "More" sheet listing every other
// view by name, and Compose as a floating button. Same views, same
// onSelect as NavRail; both are always mounted and CSS shows one.

type Item = { view: View; label: string; icon: ReactNode }

// Same cap as NavRail's badge.
function badgeLabel(count: number): string {
  return count > 99 ? '99+' : String(count)
}

// Communities covers both of its tabs: Groups ('communities') and Boards.
function isTabActiveFor(activeView: View, view: View): boolean {
  if (view === 'communities') return activeView === 'communities' || activeView === 'boards'
  return activeView === view
}

const TABS: Item[] = [
  { view: 'home', label: 'Home', icon: <HomeIcon /> },
  { view: 'communities', label: 'Community', icon: <UsersIcon /> },
  { view: 'marketplace', label: 'Market', icon: <StoreIcon /> },
  { view: 'notifications', label: 'Alerts', icon: <BellIcon /> },
  { view: 'messages', label: 'Messages', icon: <MessageSquareIcon /> },
]

const MORE: Item[] = [
  { view: 'jobs', label: 'Job Board', icon: <BriefcaseIcon /> },
  { view: 'wallet', label: 'Wallet', icon: <WalletIcon /> },
  { view: 'search', label: 'Search', icon: <SearchIcon /> },
  { view: 'bookmarks', label: 'Bookmarks', icon: <BookmarkIcon /> },
  { view: 'ask-claude', label: 'Ask AI', icon: <SparklesIcon /> },
  { view: 'settings', label: 'Settings', icon: <SettingsIcon /> },
  { view: 'about', label: 'About NOSTRAS', icon: <InfoIcon /> },
]

export function BottomNav({
  activeView,
  onSelect,
  unreadNotifications = 0,
  unreadMessages = 0,
}: {
  activeView: View
  onSelect: (view: View) => void
  unreadNotifications?: number
  unreadMessages?: number
}) {
  const [moreOpen, setMoreOpen] = useState(false)
  const activeUser = useActiveUser()
  const profile = useProfile(activeUser?.pubkey)
  const name = profile?.name || profile?.displayName || 'Profile'

  useEffect(() => {
    if (!moreOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [moreOpen])

  function go(view: View) {
    setMoreOpen(false)
    onSelect(view)
  }

  const unreadFor = (view: View) =>
    view === 'notifications' ? unreadNotifications : view === 'messages' ? unreadMessages : 0
  const isTabActive = (view: View) => isTabActiveFor(activeView, view)
  const moreActive = activeView === 'profile' || MORE.some((i) => i.view === activeView)

  return (
    <>
      {activeView !== 'compose' && (
        <button type="button" className="bottom-nav-fab" onClick={() => go('compose')} aria-label="Compose">
          <PencilIcon />
        </button>
      )}

      {moreOpen && (
        <>
          <div className="bottom-nav-backdrop" onClick={() => setMoreOpen(false)} />
          <div className="bottom-nav-sheet" role="dialog" aria-label="More">
            <button
              type="button"
              className={`bottom-nav-sheet-item${activeView === 'profile' ? ' bottom-nav-sheet-item-active' : ''}`}
              onClick={() => go('profile')}
            >
              {isSecureImageUrl(profile?.picture) ? (
                <img className="bottom-nav-sheet-avatar" src={profile.picture} alt="" />
              ) : (
                <span className="bottom-nav-sheet-avatar bottom-nav-sheet-avatar-fallback">
                  <UserIcon />
                </span>
              )}
              <span className="bottom-nav-sheet-label">{name}</span>
            </button>
            {MORE.map((item) => (
              <button
                key={item.view}
                type="button"
                className={`bottom-nav-sheet-item${activeView === item.view ? ' bottom-nav-sheet-item-active' : ''}`}
                onClick={() => go(item.view)}
              >
                {item.icon}
                <span className="bottom-nav-sheet-label">{item.label}</span>
              </button>
            ))}
          </div>
        </>
      )}

      <nav className="bottom-nav" aria-label="Main navigation">
        {TABS.map((item) => {
          const unread = unreadFor(item.view)
          return (
            <button
              key={item.view}
              type="button"
              className={`bottom-nav-tab${isTabActive(item.view) ? ' bottom-nav-tab-active' : ''}`}
              onClick={() => go(item.view === 'communities' ? lastCommunityTab() : item.view)}
              aria-label={unread > 0 ? `${item.label} (${unread} unread)` : item.label}
            >
              <span className="bottom-nav-icon">
                {item.icon}
                {unread > 0 && <span className="nav-rail-badge">{badgeLabel(unread)}</span>}
              </span>
              <span className="bottom-nav-label">{item.label}</span>
            </button>
          )
        })}
        <button
          type="button"
          className={`bottom-nav-tab${moreActive || moreOpen ? ' bottom-nav-tab-active' : ''}`}
          onClick={() => setMoreOpen((o) => !o)}
          aria-expanded={moreOpen}
          aria-label="More"
        >
          <span className="bottom-nav-icon">
            <MoreIcon />
          </span>
          <span className="bottom-nav-label">More</span>
        </button>
      </nav>
    </>
  )
}
