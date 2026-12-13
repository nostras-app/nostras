import { useState } from 'react'
import { uploadToBlossom } from '../lib/blossom'

// Photo/video/audio attachments for a small composer (comments, job
// applications). Same flow as Composer.tsx: each file goes to Blossom
// as soon as it's picked, and the finished URLs are appended to the
// content on publish, where parseContentSegments renders them inline.
export type MediaAttachment = {
  id: string
  file: File
  status: 'uploading' | 'done' | 'error'
  url?: string
  // Extra tags from the uploader (kind:15 decryption key etc.).
  tags?: string[][]
  error?: string
}

type Uploader = (file: File) => Promise<{ url: string; tags?: string[][] }>

const plainUpload: Uploader = (file) => uploadToBlossom(file)

export const MEDIA_ACCEPT = 'image/*,video/*,audio/*'

export function useMediaAttachments(upload: Uploader = plainUpload) {
  const [attachments, setAttachments] = useState<MediaAttachment[]>([])

  function addFiles(files: FileList | null) {
    if (!files) return
    for (const file of Array.from(files)) {
      const id = `${file.name}-${file.size}-${Date.now()}-${Math.random()}`
      setAttachments((prev) => [...prev, { id, file, status: 'uploading' }])
      upload(file)
        .then((result) => {
          setAttachments((prev) =>
            prev.map((a) => (a.id === id ? { ...a, status: 'done', url: result.url, tags: result.tags } : a)),
          )
        })
        .catch((e) => {
          setAttachments((prev) =>
            prev.map((a) =>
              a.id === id ? { ...a, status: 'error', error: e instanceof Error ? e.message : 'Upload failed' } : a,
            ),
          )
        })
    }
  }

  function remove(id: string) {
    setAttachments((prev) => prev.filter((a) => a.id !== id))
  }

  function clear() {
    setAttachments([])
  }

  const done = attachments.filter((a) => a.status === 'done')
  const urls = attachments.filter((a) => a.status === 'done').map((a) => a.url as string)
  const uploading = attachments.some((a) => a.status === 'uploading')

  // Text plus each URL on its own paragraph, the same layout Composer uses.
  function withMedia(text: string): string {
    return [text.trim(), ...urls].filter(Boolean).join('\n\n')
  }

  return { attachments, addFiles, remove, clear, done, urls, uploading, withMedia }
}
