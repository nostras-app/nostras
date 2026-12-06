import { useRef, useState } from 'react'
import { NDKEvent, profileFromEvent } from '@nostr-dev-kit/ndk'
import { ndk, devPublishRelaySet } from '../lib/ndk'
import { uploadToBlossom } from '../lib/blossom'
import { isSecureImageUrl } from '../lib/parseContent'
import { setCachedProfile } from '../hooks/useProfile'
import { getActiveIdentitySigner, createIdentity, importIdentity } from '../lib/identities'
import { connectBunker, connectExtension, hasNip07Extension } from '../lib/remoteSigner'

type Step = 'choice' | 'login' | 'created' | 'profile'

// What NOSTRAS has, shown before the login choice (2026-12-06 newcomer
// test: the screen talked about keypairs and showed nothing of the app).
const FEATURES = ['Communities', 'Marketplace', 'Job board', 'Paid articles & podcasts', 'AI tools paid in sats']

export function AuthGate({ onReady }: { onReady: () => void }) {
  const [step, setStep] = useState<Step>('choice')
  const [uri, setUri] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [newNsec, setNewNsec] = useState('')
  const [copied, setCopied] = useState(false)
  const [showImport, setShowImport] = useState(false)
  const [importNsec, setImportNsec] = useState('')
  const [importError, setImportError] = useState<string | null>(null)
  // Profile step (after "Create new account"): optional, skippable.
  const [profileName, setProfileName] = useState('')
  const [profileAbout, setProfileAbout] = useState('')
  const [profilePicture, setProfilePicture] = useState('')
  const [profileBusy, setProfileBusy] = useState<'upload' | 'save' | null>(null)
  const [profileError, setProfileError] = useState<string | null>(null)
  const pictureInputRef = useRef<HTMLInputElement>(null)

  function handleAnonymous() {
    ndk.signer = getActiveIdentitySigner()
    onReady()
  }

  function handleCreateAccount() {
    const { signer } = createIdentity()
    setNewNsec(signer.nsec)
    ndk.signer = signer
    setStep('created')
  }

  async function handleConnectBunker() {
    if (!uri.trim()) return
    setBusy(true)
    setError(null)
    try {
      await connectBunker(uri.trim())
      onReady()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to connect')
    } finally {
      setBusy(false)
    }
  }

  async function handleConnectExtension() {
    setBusy(true)
    setError(null)
    try {
      await connectExtension()
      onReady()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to connect extension')
    } finally {
      setBusy(false)
    }
  }

  function handleImport() {
    if (!importNsec.trim()) return
    setImportError(null)
    try {
      const { signer } = importIdentity(importNsec.trim())
      ndk.signer = signer
      onReady()
    } catch (e) {
      setImportError(e instanceof Error ? e.message : 'Could not import that key')
    }
  }

  function handlePictureUpload(file: File | undefined) {
    if (!file) return
    setProfileBusy('upload')
    setProfileError(null)
    uploadToBlossom(file)
      .then((blob) => setProfilePicture(blob.url))
      .catch((e) => setProfileError(e instanceof Error ? e.message : 'Upload failed'))
      .finally(() => setProfileBusy(null))
  }

  // A brand-new key has no kind:0 yet, so there's nothing to merge with:
  // publish just what was entered. name and display_name both get the
  // name, since clients read one or the other.
  async function handleSaveProfile() {
    const name = profileName.trim()
    if (!name) return
    setProfileBusy('save')
    setProfileError(null)
    try {
      const content: Record<string, string> = { name, display_name: name }
      if (profileAbout.trim()) content.about = profileAbout.trim()
      if (isSecureImageUrl(profilePicture)) content.picture = profilePicture
      const event = new NDKEvent(ndk, { kind: 0, content: JSON.stringify(content) })
      await event.publish(devPublishRelaySet, 8000)
      setCachedProfile(event.pubkey, profileFromEvent(event))
      onReady()
    } catch (e) {
      setProfileError(e instanceof Error ? e.message : 'Could not save your profile')
    } finally {
      setProfileBusy(null)
    }
  }

  async function handleCopyNsec() {
    await navigator.clipboard.writeText(newNsec)
    setCopied(true)
  }

  return (
    <div className="auth-gate">
      <div className="card auth-gate-card">
        <div className="brand auth-gate-brand">
          <img src="/favicon.svg" alt="" className="brand-icon" />
          <h1>NOSTRAS</h1>
        </div>

        {step === 'choice' && (
          <div className="stack">
            <p className="auth-gate-pitch">
              A Nostr client with more than a feed. Your keys and your
              wallet stay yours.
            </p>
            <ul className="auth-gate-features" aria-label="What's inside">
              {FEATURES.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
            <p className="field-hint">
              No sign-up: a Nostr identity is just a keypair. Log in with
              one you have, create one, or look around first.
            </p>
            <div className="stack">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setStep('login')}
              >
                Log in
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleCreateAccount}
              >
                Create new account
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleAnonymous}
              >
                Look around first (no sign-up)
              </button>
            </div>
            <p className="field-hint">
              Looking around creates a key stored only in this browser —
              you can connect a real signer later from Settings, but
              there's no backup shown for it now.
            </p>
          </div>
        )}

        {step === 'login' && (
          <div className="stack">
            <div className="btn-row" style={{ justifyContent: 'flex-start' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={handleConnectExtension}
                disabled={busy || !hasNip07Extension()}
                title={
                  hasNip07Extension()
                    ? undefined
                    : 'No NIP-07 browser extension detected (e.g. Alby, nos2x)'
                }
              >
                {busy
                  ? 'Connecting…'
                  : hasNip07Extension()
                    ? 'Connect browser extension (NIP-07)'
                    : 'No extension detected'}
              </button>
            </div>
            <div className="field-row">
              <input
                className="input"
                value={uri}
                onChange={(e) => setUri(e.target.value)}
                placeholder="bunker://... (NIP-46)"
              />
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={handleConnectBunker}
                disabled={busy || !uri.trim()}
              >
                {busy ? 'Connecting…' : 'Connect'}
              </button>
            </div>
            {error && <p className="alert-error">{error}</p>}

            {!showImport ? (
              <button
                type="button"
                className="auth-gate-import-toggle"
                onClick={() => setShowImport(true)}
              >
                Import an existing key instead (advanced)
              </button>
            ) : (
              <div className="stack auth-gate-import">
                <p className="alert-error">
                  Pasting a private key into any website is generally
                  unsafe — a bunker or browser extension above never
                  exposes your key to the page at all. Only do this if
                  you understand the risk and trust this device. The key
                  stays local to this browser, same as everything else
                  here — NOSTRAS never sends it anywhere.
                </p>
                <input
                  className="input"
                  type="password"
                  value={importNsec}
                  onChange={(e) => {
                    setImportNsec(e.target.value)
                    setImportError(null)
                  }}
                  placeholder="nsec1..."
                  autoComplete="off"
                />
                {importError && <p className="alert-error">{importError}</p>}
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleImport}
                  disabled={!importNsec.trim()}
                >
                  Import key
                </button>
              </div>
            )}

            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setStep('choice')
                setError(null)
                setShowImport(false)
                setImportNsec('')
                setImportError(null)
              }}
            >
              Back
            </button>
          </div>
        )}

        {step === 'created' && (
          <div className="stack">
            <p className="alert-error">
              Save this key now. It's the only way back into this
              account — if you clear your browser or switch devices
              without it, this identity is gone for good.
            </p>
            <div className="auth-gate-nsec">{newNsec}</div>
            <button type="button" className="btn btn-secondary" onClick={handleCopyNsec}>
              {copied ? 'Copied' : 'Copy key'}
            </button>
            <p className="field-hint">
              Saved to this browser too — you can switch back to it, or
              to any other identity you add later, from Settings &gt;
              Identities.
            </p>
            <button type="button" className="btn btn-primary" onClick={() => setStep('profile')}>
              I've saved it — continue
            </button>
          </div>
        )}

        {step === 'profile' && (
          <div className="stack">
            <p className="auth-gate-pitch">What should people call you?</p>
            <p className="field-hint">
              Optional, and you can change it anytime in your profile. Without
              a name, your posts show only a long key.
            </p>
            <div className="auth-gate-avatar-row">
              {isSecureImageUrl(profilePicture) ? (
                <img className="avatar auth-gate-avatar" src={profilePicture} alt="" />
              ) : (
                <span className="avatar-fallback auth-gate-avatar">
                  {profileName.trim().charAt(0).toUpperCase() || '?'}
                </span>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => pictureInputRef.current?.click()}
                disabled={profileBusy !== null}
              >
                {profileBusy === 'upload' ? 'Uploading…' : profilePicture ? 'Change picture' : 'Add a picture'}
              </button>
              <input
                ref={pictureInputRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => handlePictureUpload(e.target.files?.[0])}
              />
            </div>
            <input
              className="input"
              value={profileName}
              onChange={(e) => setProfileName(e.target.value)}
              placeholder="Name"
              maxLength={50}
              aria-label="Name"
            />
            <textarea
              className="input"
              value={profileAbout}
              onChange={(e) => setProfileAbout(e.target.value)}
              placeholder="A line about you (optional)"
              rows={2}
              maxLength={300}
              aria-label="About"
            />
            {profileError && <p className="alert-error">{profileError}</p>}
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleSaveProfile}
              disabled={!profileName.trim() || profileBusy !== null}
            >
              {profileBusy === 'save' ? 'Saving…' : 'Save and continue'}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onReady}
              disabled={profileBusy === 'save'}
            >
              Skip for now
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
