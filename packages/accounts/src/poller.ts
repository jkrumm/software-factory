// The quota poller's schedule (packages/accounts/docs/accounts.md §Operate): when each account is attempted and when the hourly
// slow lane runs. No file, process, network or clock access lives here; `claude-account poll --daemon` hands them in.

/** Cadence of an account a session is feeding, and of an idle one. */
export const POLL_ACTIVE_MS = 10 * 60_000
export const POLL_IDLE_MS = 30 * 60_000
/** A statusline feed younger than this marks the account active. */
export const POLL_ACTIVE_FEED_MS = 60 * 60_000
/** Each wait is its cadence times a random factor in [1 - POLL_JITTER, 1 + POLL_JITTER]. */
export const POLL_JITTER = 0.2
export const SLOW_LANE_MS = 60 * 60_000
/** The longest sleep: the registry is re-read at least this often. */
const TICK_MAX_MS = 60_000

export interface PollerDeps {
  now: () => number
  /** In [0, 1). */
  random: () => number
  /** Resolves after `ms`, or at once when `signal` aborts. */
  sleep: (ms: number, signal: AbortSignal) => Promise<void>
  /** The enabled accounts, read again every tick. */
  accounts: () => string[]
  /** When a statusline last fed the account; null when never. */
  lastFeedAt: (id: string) => number | null
  attempt: (ids: string[]) => Promise<void>
  /** The login keepalive over every account: it stands for that tick's attempts. */
  slowLane: () => Promise<void>
  log: (message: string) => void
  signal: AbortSignal
}

/** Runs until `signal` aborts. A step that throws is one log line; its accounts wait their cadence like any other. */
export async function runPoller(d: PollerDeps): Promise<void> {
  const next = new Map<string, number>() // an account without an entry is due now: the first attempt is at start
  let slowAt = d.now()
  const guard = async (what: string, step: () => Promise<void>) => {
    try {
      await step()
    } catch (e) {
      d.log(`poll: ${what} failed: ${(e as Error).message}`)
    }
  }
  while (!d.signal.aborted) {
    let wait = TICK_MAX_MS
    await guard('tick', async () => {
      const now = d.now()
      const ids = d.accounts()
      for (const id of next.keys()) if (!ids.includes(id)) next.delete(id)
      const schedule = (id: string) => {
        const feed = d.lastFeedAt(id)
        const cadence = feed !== null && now - feed < POLL_ACTIVE_FEED_MS ? POLL_ACTIVE_MS : POLL_IDLE_MS
        next.set(id, now + cadence * (1 + POLL_JITTER * (2 * d.random() - 1)))
      }
      if (slowAt <= now) {
        slowAt = now + SLOW_LANE_MS
        ids.forEach(schedule)
        await guard('slow lane', d.slowLane)
      } else {
        const due = ids.filter((id) => (next.get(id) ?? now) <= now)
        due.forEach(schedule)
        if (due.length) await guard(`attempt of ${due.join(', ')}`, () => d.attempt(due))
      }
      wait = Math.min(TICK_MAX_MS, slowAt - d.now(), ...[...next.values()].map((at) => at - d.now()))
    })
    if (!d.signal.aborted) await d.sleep(Math.max(1000, wait), d.signal)
  }
}
