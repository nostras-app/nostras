import { uploadToBlossom, stripExifFromImage } from './blossom'
import { withTimeout } from './podcast'

// NIP-17 kind:15 file messages: the file is encrypted with AES-GCM in the
// browser before it goes to Blossom, so the media server only ever holds
// ciphertext. The key and nonce travel inside the gift-wrapped (NIP-59)
// message, so only the two people in the conversation can open it.
//
// Byte format matches Amethyst (its DMFileDecryptionTest): a 32-byte key
// and a 16-byte nonce, both hex in the `decryption-key` /
// `decryption-nonce` tags, ciphertext with the 16-byte GCM tag appended
// (what Web Crypto produces and expects).

export const DM_FILE_KIND = 15

// blossom.primal.net (our default for public media) sniffs content and
// rejects ciphertext with 415. These two accepted an
// application/octet-stream upload and serve it back with CORS (checked
// 2026-12-14); nostr.download is also Amethyst's default.
const ENCRYPTED_BLOB_SERVERS = ['https://nostr.download', 'https://blossom.yakihonne.com']

const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024
const DOWNLOAD_TIMEOUT_MS = 30000

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[0-9a-fA-F]*$/.test(hex) || hex.length % 2 !== 0 || hex.length === 0) return null
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

async function sha256Hex(data: Uint8Array<ArrayBuffer>): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', data)))
}

export type EncryptedUpload = { url: string; tags: string[][] }

// Encrypts and uploads one file; returns the URL (the kind:15 content)
// and the tags the message needs.
export async function encryptAndUploadFile(file: File): Promise<EncryptedUpload> {
  const clean = await stripExifFromImage(file)
  const plain = new Uint8Array(await clean.arrayBuffer())
  const key = crypto.getRandomValues(new Uint8Array(32))
  const nonce = crypto.getRandomValues(new Uint8Array(16))
  const cryptoKey = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt'])
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, cryptoKey, plain))

  const [ox, x] = await Promise.all([sha256Hex(plain), sha256Hex(cipher)])
  const upload = new File([cipher], 'encrypted', { type: 'application/octet-stream' })
  let blob: Awaited<ReturnType<typeof uploadToBlossom>> | null = null
  let lastError: unknown = null
  for (const server of ENCRYPTED_BLOB_SERVERS) {
    try {
      blob = await uploadToBlossom(upload, server)
      break
    } catch (e) {
      lastError = e
    }
  }
  if (!blob) throw lastError instanceof Error ? lastError : new Error('Upload failed')

  const tags: string[][] = [
    ['file-type', clean.type || 'application/octet-stream'],
    ['encryption-algorithm', 'aes-gcm'],
    ['decryption-key', toHex(key)],
    ['decryption-nonce', toHex(nonce)],
    ['x', x],
    ['ox', ox],
    ['size', String(cipher.byteLength)],
  ]
  if (clean.type.startsWith('image/') && clean.type !== 'image/svg+xml') {
    try {
      const bitmap = await createImageBitmap(clean)
      tags.push(['dim', `${bitmap.width}x${bitmap.height}`])
      bitmap.close()
    } catch {
      // dim is optional
    }
  }
  return { url: blob.url, tags }
}

export function dmFileType(tags: string[][]): string {
  return tags.find((t) => t[0] === 'file-type')?.[1] ?? ''
}

// Conversation-list preview for a kind:15 message.
export function dmFileLabel(tags: string[][]): string {
  const type = dmFileType(tags)
  if (type.startsWith('image/')) return '📷 Photo'
  if (type.startsWith('video/')) return '🎬 Video'
  if (type.startsWith('audio/')) return '🎵 Audio'
  return '📎 File'
}

// One decryption per URL for the session (every view stays mounted, and
// the same message can render in more than one place).
const decrypted = new Map<string, Promise<string>>()

// Downloads, checks and decrypts a kind:15 file; resolves to a blob: URL
// of the original file. The URL, key and nonce come from the other
// person's message, so everything is checked: https only, a size cap,
// the ciphertext hash (`x`) when present, and GCM's own authentication.
export function decryptDmFile(url: string, tags: string[][]): Promise<string> {
  const cached = decrypted.get(url)
  if (cached) return cached
  const promise = (async () => {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new Error('Invalid file link')
    }
    if (parsed.protocol !== 'https:') throw new Error('File link is not https')
    const algorithm = tags.find((t) => t[0] === 'encryption-algorithm')?.[1]
    if (algorithm && algorithm.toLowerCase() !== 'aes-gcm') throw new Error(`Unsupported encryption: ${algorithm}`)
    const key = fromHex(tags.find((t) => t[0] === 'decryption-key')?.[1] ?? '')
    const nonce = fromHex(tags.find((t) => t[0] === 'decryption-nonce')?.[1] ?? '')
    if (!key || ![16, 24, 32].includes(key.length) || !nonce) throw new Error('Missing decryption key')

    const res = await withTimeout(fetch(parsed.href), DOWNLOAD_TIMEOUT_MS, 'Download timed out')
    if (!res.ok) throw new Error(`Download failed (${res.status})`)
    const length = Number(res.headers.get('content-length') ?? 0)
    if (length > MAX_DOWNLOAD_BYTES) throw new Error('File is too large to open here')
    const cipher = new Uint8Array(await withTimeout(res.arrayBuffer(), DOWNLOAD_TIMEOUT_MS, 'Download timed out'))
    if (cipher.byteLength > MAX_DOWNLOAD_BYTES) throw new Error('File is too large to open here')

    const expected = tags.find((t) => t[0] === 'x')?.[1]?.toLowerCase()
    if (expected && (await sha256Hex(cipher)) !== expected) throw new Error('File does not match the message')

    const cryptoKey = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt'])
    let plain: ArrayBuffer
    try {
      plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, cryptoKey, cipher)
    } catch {
      // Early 0xChat builds used the nonce's hex *text* as the IV;
      // Amethyst accepts both (its DecryptBlobTest), so do we.
      const nonceText = new TextEncoder().encode(tags.find((t) => t[0] === 'decryption-nonce')?.[1] ?? '')
      try {
        plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonceText }, cryptoKey, cipher)
      } catch {
        throw new Error('Could not decrypt the file')
      }
    }
    return URL.createObjectURL(new Blob([plain], { type: dmFileType(tags) || 'application/octet-stream' }))
  })()
  decrypted.set(url, promise)
  // A failure (timeout, offline) shouldn't stick for the whole session.
  promise.catch(() => decrypted.delete(url))
  return promise
}
