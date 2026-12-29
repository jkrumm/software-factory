import type { AtWork, AtWorkAgent, AtWorkPush, ReadChange } from '@software-factory/contract'
import { reportLine } from '../kernel/telemetry.ts'

/** The kinds of change that can move an agent's station or line, or the list of agents. */
const MOVES: ReadonlySet<string> = new Set(['agent', 'session', 'issue', 'queue'])
/** A burst of changes is one read: the next one starts no sooner than this after the last. */
const GAP_MS = 500

/** A figure that only counts minutes moves the frame once a whole minute has passed. */
const minute = (value: number | null | undefined): number | null => (value == null ? null : Math.floor(value))
const markOf = (agent: AtWorkAgent): string =>
  JSON.stringify({
    ...agent,
    hereMinutes: minute(agent.hereMinutes),
    workedMinutes: minute(agent.workedMinutes),
    waitedMinutes: minute(agent.waitedMinutes),
  })

interface Sent {
  marks: ReadonlyMap<string, string>
  order: string
  proving: string
  aside: string
}

const sentOf = (work: AtWork): Sent => ({
  marks: new Map(work.agents.map((agent) => [agent.issue, markOf(agent)])),
  order: work.agents.map((agent) => agent.issue).join(),
  proving: JSON.stringify(work.proving),
  aside: JSON.stringify(work.aside),
})

/** What a frame says of `work` after `before` was sent; null when nothing moved. */
function frameOf(work: AtWork, before: Sent | null, next: Sent): AtWorkPush | null {
  if (!before) return { work }
  const agents = work.agents.filter((agent) => before.marks.get(agent.issue) !== next.marks.get(agent.issue))
  const proving = before.proving !== next.proving
  const aside = before.aside !== next.aside
  if (agents.length === 0 && !proving && !aside && before.order === next.order) return null
  return {
    at: work.at,
    order: work.agents.map((agent) => agent.issue),
    agents,
    ...(proving ? { proving: work.proving } : {}),
    ...(aside ? { aside: work.aside } : {}),
  }
}

export interface AtWorkFeed {
  /** the changes just read; answers the frame that is ready, if one is */
  poll: (changes: readonly ReadChange[]) => AtWorkPush | null
  /** resolves when the read in flight ends; null with none */
  reading: () => Promise<void> | null
}

/**
 * The agents at work, carried by one connection of the change stream, so a page reads none of them again. It never holds
 * the stream up: a change starts a read, a later poll takes its answer.
 */
export function atWorkFeed(options: {
  read: () => Promise<AtWork | null>
  /** told of every change that moves a station before the read, so no answer from before it is served */
  heard: (at: number) => void
  now?: () => number
}): AtWorkFeed {
  const now = options.now ?? Date.now
  let dirty = false
  let lastRead = -Infinity
  let running: Promise<void> | null = null
  let ready: AtWorkPush | null = null
  let sent: Sent | null = null

  const read = async () => {
    try {
      const work = await options.read()
      if (!work) return
      const next = sentOf(work)
      ready = frameOf(work, sent, next)
      sent = next
    } catch (error) {
      reportLine('warn', `the change stream has no agents at work: ${String(error)}`, 'read.at_work_feed_failed')
      sent = null
      ready = { failed: true }
    } finally {
      running = null
    }
  }

  return {
    poll(changes) {
      for (const change of changes) {
        if (!MOVES.has(change.kind)) continue
        dirty = true
        options.heard(Date.parse(change.at))
      }
      // taken first: a frame not yet taken is never written over, and the next read starts in this same poll
      const out = ready
      ready = null
      if (dirty && !running && now() - lastRead >= GAP_MS) {
        dirty = false
        lastRead = now()
        running = read()
      }
      return out
    },
    reading: () => running,
  }
}
