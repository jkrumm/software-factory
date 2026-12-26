import type { QueueEntry } from './capacity-admit.ts'

/** The queue as admission's newest look found it, in memory only: `GET /v1/queue` reads it and never looks itself. */
export interface QueueLook {
  at: Date
  queue: readonly QueueEntry[]
}

export interface QueueLooks {
  set: (look: QueueLook) => void
  /** null: none since this server started */
  get: () => QueueLook | null
}

export function queueLooks(): QueueLooks {
  let last: QueueLook | null = null
  return {
    set: (look) => {
      last = look
    },
    get: () => last,
  }
}
