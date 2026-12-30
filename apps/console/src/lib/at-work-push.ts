import type { AtWork, AtWorkPush, ThreadView } from '@software-factory/contract'
import type { QueryClient } from '@tanstack/react-query'
import type { Scheduler } from 'basalt-ui'
import { atMost, REAL_CLOCK, UNREADABLE_PART_MS } from './at-most.ts'

const WORK_KEY = ['at-work']

type Delta = Extract<AtWorkPush, { order: string[] }>

/** The answer after a delta; null when it names an agent this page was never told of. */
function merged(held: AtWork, delta: Delta): AtWork | null {
  const byIssue = new Map([...held.agents, ...delta.agents].map((agent) => [agent.issue, agent]))
  const agents = delta.order.flatMap((issue) => byIssue.get(issue) ?? [])
  if (agents.length !== delta.order.length) return null
  return { at: delta.at, agents, proving: delta.proving ?? held.proving, aside: delta.aside ?? held.aside }
}

/** A chat's page with its cards' agents where they stand now; the page itself when none moved. */
function withStations(view: ThreadView, work: AtWork): ThreadView {
  const agents = new Map(work.agents.map((agent) => [agent.issue, agent]))
  let moved = false
  const entries = view.work.map((entry) => {
    const agent = entry.group === 'atWork' && entry.ref.issue ? agents.get(entry.ref.issue) : undefined
    if (!agent) return entry
    const next = {
      ...entry,
      station: agent.station,
      since: agent.since ?? entry.since,
      say: agent.say,
      usualMinutes: agent.usualMinutes,
    }
    if (
      next.station === entry.station &&
      next.since === entry.since &&
      next.say?.words === entry.say?.words &&
      next.usualMinutes === entry.usualMinutes
    )
      return entry
    moved = true
    return next
  })
  return moved ? { ...view, work: entries } : view
}

/**
 * Puts what the stream says of the agents at work into the cache: the at-work read and the cards of every chat held, so
 * neither is asked again for a station. Undefined: a frame that did not parse. While nothing is held (a part this page
 * cannot read, or a delta it cannot apply) the whole read is asked for, at most once a minute.
 */
export function atWorkTaker(
  client: QueryClient,
  clock: Scheduler = REAL_CLOCK,
): (push: AtWorkPush | undefined) => Promise<void> {
  let held: AtWork | null = null
  const readWhole = atMost(() => void client.invalidateQueries({ queryKey: WORK_KEY }), UNREADABLE_PART_MS, clock)
  return async (push) => {
    if (push && 'work' in push) held = push.work
    else if (push && 'order' in push && held) held = merged(held, push)
    else held = null
    const work = held
    if (!work) return readWhole.call()
    client.setQueriesData<ThreadView>({ queryKey: ['thread'] }, (view) => view && withStations(view, work))
    if (!client.getQueryState(WORK_KEY)) return
    // a read on its way began before this: it would put an older answer back
    await client.cancelQueries({ queryKey: WORK_KEY })
    client.setQueryData(WORK_KEY, held)
  }
}
