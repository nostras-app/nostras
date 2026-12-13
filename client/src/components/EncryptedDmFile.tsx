import { useEffect, useState } from 'react'
import { decryptDmFile, dmFileType } from '../lib/dmFiles'

// Renders a NIP-17 kind:15 file message: downloads the ciphertext,
// decrypts it in the browser and shows the original as image, video,
// audio or a download link. The src is a blob: URL of data we decrypted
// ourselves (never a remote URL), so isSecureImageUrl doesn't apply.
export function EncryptedDmFile({ url, tags }: { url: string; tags: string[][] }) {
  const [src, setSrc] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const type = dmFileType(tags)

  useEffect(() => {
    let cancelled = false
    decryptDmFile(url, tags).then(
      (u) => !cancelled && setSrc(u),
      (e) => !cancelled && setError(e instanceof Error ? e.message : 'Could not open the file'),
    )
    return () => {
      cancelled = true
    }
  }, [url, tags])

  if (error) return <p className="dm-file-status">🔒 Encrypted file: {error}</p>
  if (!src) return <p className="dm-file-status">🔒 Decrypting file…</p>

  return (
    <div className="note-media dm-file">
      {type.startsWith('image/') ? (
        <img className="note-media-image is-loaded" src={src} alt="" />
      ) : type.startsWith('video/') ? (
        <video className="note-media-video" src={src} controls />
      ) : type.startsWith('audio/') ? (
        <audio className="note-media-audio" src={src} controls />
      ) : (
        <a className="note-link" href={src} download="file">
          Download file{type ? ` (${type})` : ''}
        </a>
      )}
    </div>
  )
}
