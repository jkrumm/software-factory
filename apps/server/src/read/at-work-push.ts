import type { AtWork, AtWorkAgent, AtWorkPush } from '@software-factory/contract'
import { type PushFeed, pushFeed } from './push-feed.ts'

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

export type AtWorkFeed = PushFeed<AtWorkPush>

/** The agents at work, carried by one connection of the change stream, so a page reads none of them again. */
export function atWorkFeed(options: {
  read: () => Promise<AtWork | null>
  heard: (at: number) => void
  now?: () => number
  /** the deploy and merge locks held now: taking or dropping one starts or stops going live, and writes no change */
  lockMarks?: (() => string) | undefined
}): AtWorkFeed {
  let marks = options.lockMarks?.()
  return pushFeed<AtWork, Sent, AtWorkPush>({
    ...options,
    stirred: () => {
      const held = options.lockMarks?.()
      if (held === marks) return false
      marks = held
      return true
    },
    moves: (change) => MOVES.has(change.kind),
    gapMs: GAP_MS,
    frame: (work, before) => {
      const sent = sentOf(work)
      return { push: frameOf(work, before, sent), sent }
    },
    failed: { failed: true },
    what: 'agents at work',
  })
}
