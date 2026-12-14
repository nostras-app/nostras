import { useEffect, useMemo, useRef, useState } from 'react'
import { nip19 } from '@nostr-dev-kit/ndk'
import { ndk } from '../lib/ndk'
import { useActiveUser } from '../hooks/useActiveUser'
import { useProfile, getCachedProfile, useProfileCacheVersion } from '../hooks/useProfile'
import { viewProfile } from '../lib/navigation'
import type { Conversation } from '../hooks/useDirectMessages'
import { sendDirectMessage, LEGACY_DM_KIND } from '../lib/dm'
import { formatRelativeTime } from '../lib/time'
import { ArrowLeftIcon, ImageIcon, MessageSquareIcon, TrashIcon, XIcon } from './icons'
import { NoteContent } from './NoteContent'
import { useMediaAttachments, MEDIA_ACCEPT } from '../hooks/useMediaAttachments'
import { encryptAndUploadFile, dmFileLabel, DM_FILE_KIND } from '../lib/dmFiles'
import { EncryptedDmFile } from './EncryptedDmFile'
import { hideDmMessage, clearDmConversation } from '../lib/dmHidden'
import { publishCurrentPreferences } from '../lib/appData'
import { isSecureImageUrl } from '../lib/parseContent'

function peerLabel(peerPubkey: string, name: string | null | undefined) {
  return name || `${nip19.npubEncode(peerPubkey).slice(0, 12)}…`
}

function ConversationList({
  conversations,
  loading,
  decrypting,
  onSelect,
}: {
  conversations: Conversation[]
  loading: boolean
  decrypting: boolean
  onSelect: (peerPubkey: string) => void
}) {
  const activeUser = useActiveUser()
  const [showUnknown, setShowUnknown] = useState(false)
  const profileVersion = useProfileCacheVersion()
  // Old-format (NIP-04) conversations from a sender with no profile that
  // you never answered: nearly always spam (a wave of ~30 such senders on
  // 2026-11-03). Collapsed, but still mounted, so their rows keep fetching
  // profiles and a real sender moves up as soon as one arrives.
  const { known, unknown } = useMemo(() => {
    void profileVersion
    const known: Conversation[] = []
    const unknown: Conversation[] = []
    for (const c of conversations) {
      const legacyOnly = c.messages.every((m) => m.kind === LEGACY_DM_KIND)
      const replied = c.messages.some((m) => m.senderPubkey === activeUser?.pubkey)
      if (legacyOnly && !replied && !getCachedProfile(c.peerPubkey)) unknown.push(c)
      else known.push(c)
    }
    return { known, unknown }
  }, [conversations, activeUser, profileVersion])

  if (loading && conversations.length === 0) {
    return (
      <div className="feed-empty">
        <p>Loading conversations…</p>
      </div>
    )
  }

  // Distinct from "loading" — the subscription itself has settled, but a
  // remote (bunker) signer is still working through decrypting a real
  // inbox. Without this, conversations.length === 0 would misleadingly
  // flash "No messages yet" while decryption is still genuinely pending.
  if (decrypting && conversations.length === 0) {
    return (
      <div className="feed-empty">
        <p>Decrypting messages…</p>
      </div>
    )
  }

  if (conversations.length === 0) {
    return (
      <div className="feed-empty">
        <MessageSquareIcon className="feed-empty-icon" />
        <p>No messages yet.</p>
        <p className="feed-empty-hint">
          Start a new conversation above using someone's npub.
        </p>
      </div>
    )
  }

  return (
    <>
    <ul className="dm-conversation-list">
      {known.map((c) => (
        <ConversationRow key={c.peerPubkey} conversation={c} onSelect={onSelect} />
      ))}
    </ul>
    {unknown.length > 0 && (
      <div className="dm-unknown-senders">
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowUnknown((v) => !v)}>
          {showUnknown ? 'Hide' : 'Show'} old-format DMs from {unknown.length} unknown sender
          {unknown.length === 1 ? '' : 's'}
        </button>
        {/* style, not the hidden attribute: .dm-conversation-list's
            display:flex would override it. */}
        <ul className="dm-conversation-list" style={showUnknown ? undefined : { display: 'none' }}>
          {unknown.map((c) => (
            <ConversationRow key={c.peerPubkey} conversation={c} onSelect={onSelect} />
          ))}
        </ul>
      </div>
    )}
    </>
  )
}

function ConversationRow({
  conversation,
  onSelect,
}: {
  conversation: Conversation
  onSelect: (peerPubkey: string) => void
}) {
  const profile = useProfile(conversation.peerPubkey)
  const label = peerLabel(conversation.peerPubkey, profile?.name || profile?.displayName)

  return (
    <li>
      <button
        type="button"
        className="dm-conversation-item"
        onClick={() => onSelect(conversation.peerPubkey)}
      >
        {isSecureImageUrl(profile?.picture) ? (
          <img className="avatar" src={profile.picture} alt="" />
        ) : (
          <span className="avatar-fallback">{label.charAt(0)}</span>
        )}
        <div className="dm-conversation-item-body">
          <div className="dm-conversation-item-meta">
            <span className="feed-item-name">{label}</span>
            <span className="feed-item-time">
              {formatRelativeTime(conversation.lastMessage.createdAt)}
            </span>
          </div>
          <p className="dm-conversation-preview">
            {conversation.lastMessage.kind === DM_FILE_KIND
              ? dmFileLabel(conversation.lastMessage.tags)
              : conversation.lastMessage.content}
          </p>
        </div>
      </button>
    </li>
  )
}

function Thread({
  peerPubkey,
  conversation,
  onBack,
}: {
  peerPubkey: string
  conversation: Conversation | undefined
  onBack: () => void
}) {
  const activeUser = useActiveUser()
  const profile = useProfile(peerPubkey)
  const label = peerLabel(peerPubkey, profile?.name || profile?.displayName)
  const messages = conversation?.messages ?? []
  // Every message so far came in the old NIP-04 format: replies still go
  // out as NIP-17, which their app may not read.
  const legacyOnly = messages.length > 0 && messages.every((m) => m.kind === LEGACY_DM_KIND)
  const npub = nip19.npubEncode(peerPubkey)

  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState(false)
  const [npubCopied, setNpubCopied] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  // Files are encrypted before upload and sent as NIP-17 kind:15 messages.
  const media = useMediaAttachments(encryptAndUploadFile)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Deletions only affect this user's view (see lib/dmHidden.ts) and sync
  // to their other devices through NIP-78 app data.
  function handleDelete(wrapId: string) {
    hideDmMessage(wrapId)
    publishCurrentPreferences().catch(() => {})
  }

  function handleClearChat() {
    const newest = messages.reduce((max, m) => Math.max(max, m.createdAt), 0)
    clearDmConversation(
      peerPubkey,
      messages.map((m) => m.wrapId),
      Math.max(newest, Math.floor(Date.now() / 1000)),
    )
    setConfirmClear(false)
    publishCurrentPreferences().catch(() => {})
  }

  function handleCopyNpub() {
    navigator.clipboard.writeText(npub)
    setNpubCopied(true)
    setTimeout(() => setNpubCopied(false), 1500)
  }

  async function handleSend() {
    const trimmed = draft.trim()
    const files = media.done
    if ((!trimmed && files.length === 0) || sending || media.uploading) return
    setSending(true)
    setError(false)
    try {
      const recipient = ndk.getUser({ pubkey: peerPubkey })
      // Text first, then one kind:15 message per file, in order.
      if (trimmed) await sendDirectMessage(recipient, trimmed)
      setDraft('')
      for (const f of files) {
        await sendDirectMessage(recipient, f.url as string, DM_FILE_KIND, f.tags ?? [])
        media.remove(f.id)
      }
    } catch {
      setError(true)
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="dm-thread">
      <div className="dm-thread-header">
        <button type="button" className="dm-back-btn" onClick={onBack} title="Back">
          <ArrowLeftIcon />
        </button>
        <button
          type="button"
          className="dm-thread-avatar-btn"
          onClick={() => viewProfile(peerPubkey)}
          title="View profile"
        >
          {isSecureImageUrl(profile?.picture) ? (
            <img className="avatar" src={profile.picture} alt="" />
          ) : (
            <span className="avatar-fallback">{label.charAt(0)}</span>
          )}
        </button>
        <div className="dm-thread-identity">
          <button
            type="button"
            className="dm-thread-name-btn"
            onClick={() => viewProfile(peerPubkey)}
          >
            {label}
          </button>
          <button type="button" className="profile-npub" onClick={handleCopyNpub}>
            {npubCopied ? 'Copied!' : `${npub.slice(0, 16)}…`}
          </button>
        </div>
        {messages.length > 0 && !confirmClear && (
          <button
            type="button"
            className="btn btn-secondary btn-sm dm-clear-btn"
            onClick={() => setConfirmClear(true)}
          >
            Clear chat
          </button>
        )}
      </div>

      {confirmClear && (
        <div className="dm-clear-confirm">
          <p className="field-hint">
            Delete {messages.length === 1 ? 'this message' : `all ${messages.length} messages`} in
            this chat from NOSTRAS on your devices? Nostr
            can't remove them from relays or from the other person's app.
          </p>
          <div className="btn-row">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirmClear(false)}>
              Cancel
            </button>
            <button type="button" className="btn btn-danger btn-sm" onClick={handleClearChat}>
              Delete all
            </button>
          </div>
        </div>
      )}

      <div className="dm-thread-messages">
        {messages.length === 0 && (
          <p className="dm-thread-empty-hint">No messages in this conversation yet.</p>
        )}
        {messages.map((msg) => (
          <div
            key={msg.wrapId}
            className={`dm-bubble${
              msg.senderPubkey === activeUser?.pubkey ? ' dm-bubble-own' : ' dm-bubble-peer'
            }`}
          >
            {/* NoteContent (2026-12-14): attached photos, video and audio
                (Blossom URLs in the message) play inline; links and
                nostr: mentions become tappable. */}
            <div className="dm-bubble-content">
              {msg.kind === DM_FILE_KIND ? (
                <EncryptedDmFile url={msg.content} tags={msg.tags} />
              ) : (
                <NoteContent content={msg.content} />
              )}
            </div>
            <div className="dm-bubble-footer">
              <span className="dm-bubble-time">
                {formatRelativeTime(msg.createdAt)}
                {msg.kind === LEGACY_DM_KIND && (
                  <span title="Sent in the old DM format (NIP-04): the relay can see who wrote to whom">
                    {' · old format'}
                  </span>
                )}
              </span>
              <button
                type="button"
                className="dm-bubble-delete"
                onClick={() => handleDelete(msg.wrapId)}
                title="Delete for me (it stays on relays and in the other person's app)"
                aria-label="Delete message"
              >
                <TrashIcon />
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className="dm-compose">
        {legacyOnly && (
          <p className="field-hint">
            This person wrote in the old DM format (NIP-04). Your reply is sent as NIP-17; if their app
            doesn't support it yet, they won't see it there.
          </p>
        )}
        <textarea
          className="textarea"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Write a message…"
          rows={2}
        />
        {media.attachments.length > 0 && (
          <div className="composer-attachments">
            {media.attachments.map((a) => (
              <div key={a.id} className="composer-attachment-chip">
                {a.status === 'uploading' && <span>Uploading {a.file.name}…</span>}
                {a.status === 'done' && <span>✓ {a.file.name}</span>}
                {a.status === 'error' && <span className="alert-error">{a.error}</span>}
                <button
                  type="button"
                  className="composer-attachment-remove"
                  onClick={() => media.remove(a.id)}
                  title="Remove"
                >
                  <XIcon />
                </button>
              </div>
            ))}
            <p className="field-hint">
              Files are encrypted before upload; only you and the other person can open them. Apps without
              encrypted-file support (NIP-17) show a link that won't open.
            </p>
          </div>
        )}
        <div className="btn-row">
          <input
            ref={fileInputRef}
            type="file"
            accept={MEDIA_ACCEPT}
            multiple
            hidden
            onChange={(e) => {
              media.addFiles(e.target.files)
              e.target.value = ''
            }}
          />
          <button
            type="button"
            className="btn btn-secondary btn-sm composer-attach-btn"
            onClick={() => fileInputRef.current?.click()}
            title="Attach photo, video or audio"
            aria-label="Attach photo, video or audio"
          >
            <ImageIcon />
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={handleSend}
            disabled={sending || media.uploading || (!draft.trim() && media.done.length === 0)}
          >
            {sending ? 'Sending…' : media.uploading ? 'Uploading…' : 'Send'}
          </button>
        </div>
        {error && <p className="alert-error">Couldn't send — check the recipient and try again.</p>}
      </div>
    </div>
  )
}

// conversations/loading/decrypting are lifted to App.tsx (which owns
// useDirectMessages(active) directly) rather than called here, so the
// nav rail's unread badge can read the exact same live conversation
// list without opening a second, duplicate subscription to the same
// filter/decrypt pipeline — this hook's own lazy-decrypt design
// (see useDirectMessages.ts) already depends on there being exactly one
// instance keyed to the real `active` state, not two independent ones
// that could each think they own the "active" catch-up behavior.
export function MessagesView({
  initialPeer,
  conversations,
  loading,
  decrypting,
}: {
  initialPeer?: string | null
  conversations: Conversation[]
  loading: boolean
  decrypting: boolean
}) {
  const [selectedPeer, setSelectedPeer] = useState<string | null>(null)
  const [newPeerInput, setNewPeerInput] = useState('')
  const [newPeerError, setNewPeerError] = useState(false)

  // Driven by lib/navigation.ts's startDmWith() (e.g. AboutModal's "Message
  // the developer" action) — re-runs on every initialPeer change so
  // re-triggering it while already on this view still re-opens the thread.
  useEffect(() => {
    if (initialPeer) setSelectedPeer(initialPeer)
  }, [initialPeer])

  function handleStartConversation() {
    const trimmed = newPeerInput.trim()
    if (!trimmed) return
    try {
      const decoded = nip19.decode(trimmed)
      if (decoded.type !== 'npub') throw new Error('not an npub')
      setSelectedPeer(decoded.data)
      setNewPeerInput('')
      setNewPeerError(false)
    } catch {
      setNewPeerError(true)
    }
  }

  if (selectedPeer) {
    const conversation = conversations.find((c) => c.peerPubkey === selectedPeer)
    return (
      <Thread
        peerPubkey={selectedPeer}
        conversation={conversation}
        onBack={() => setSelectedPeer(null)}
      />
    )
  }

  return (
    <div className="dm-view">
      <div className="field-row">
        <input
          className="input"
          value={newPeerInput}
          onChange={(e) => {
            setNewPeerInput(e.target.value)
            setNewPeerError(false)
          }}
          onKeyDown={(e) => e.key === 'Enter' && handleStartConversation()}
          placeholder="npub1… — start a new conversation"
        />
        <button
          type="button"
          className="btn btn-primary"
          onClick={handleStartConversation}
          disabled={!newPeerInput.trim()}
        >
          Start
        </button>
      </div>
      {newPeerError && <p className="alert-error">That doesn't look like a valid npub.</p>}
      <p className="field-hint">
        NIP-17 direct messages — end-to-end encrypted, and the relay only
        ever sees two random-looking wrapper pubkeys, not who's really
        talking to whom.
      </p>

      <ConversationList
        conversations={conversations}
        loading={loading}
        decrypting={decrypting}
        onSelect={setSelectedPeer}
      />
    </div>
  )
}
