// The help-request queue written by watcher.js and read by run.js.
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { STATE_DIR } from './config.js'

export const HELP_QUEUE = path.join(STATE_DIR, 'help-queue.jsonl')

export function readHelpQueue() {
  try {
    return readFileSync(HELP_QUEUE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch {
    return []
  }
}

// Requests not yet shown to a run, newest first, and still fresh enough
// that a reply helps (people get answers fast or move on).
export function pendingHelpRequests({ excludeIds = [], maxAgeHours = 6, limit = 8 } = {}) {
  const cutoff = Math.floor(Date.now() / 1000) - maxAgeHours * 3600
  const skip = new Set(excludeIds)
  return readHelpQueue()
    .filter((q) => !skip.has(q.id) && q.created_at >= cutoff)
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, limit)
}
