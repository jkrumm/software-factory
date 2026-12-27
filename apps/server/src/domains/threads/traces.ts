import type { Key } from '../../kernel/keys.ts'

/**
 * The lines the factory leaves in a chat about what it did by itself (kind `note`): they wake nobody and raise no dot.
 * A line's id is the event's key, so an event is one line however often it is read. Pure.
 */

export const TRACE_IDS = 'trace:'

/** What a line is about, so a read can say what became of it. */
export interface Trace {
  /** an Issue put next, which he may take back while it has not started; `at` names that entry, as its row is reused */
  offer?: { issue: string; at: string }
  /** a fault of `GET /v1/faults`, for its strip of times */
  fault?: string
}

export interface TraceLine {
  id: Key
  text: string
  trace: Trace | null
}

const id = (...parts: string[]): Key => `${TRACE_IDS}${parts.join(':')}` as Key

/** "14:52" in the host's zone. */
const clockIn = (at: Date, zone: string): string =>
  new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone }).format(at)

/** An Issue the factory put next by itself. */
export interface AutoNext {
  issue: string
  repo: string
  title: string
  at: Date
  endedAt: Date | null
  endedHow: string | null
}

/** Its start and its undo are a line each; an entry that ended any other way says nothing more. */
export function cureLines(one: AutoNext): TraceLine[] {
  const key = (what: string) => id('cure', what, one.issue, one.at.toISOString())
  const lines: TraceLine[] = [
    {
      id: key('next'),
      text: `Its cure goes next: ${one.title}`,
      trace: { offer: { issue: one.issue, at: one.at.toISOString() } },
    },
  ]
  if (one.endedAt && one.endedHow === 'started')
    lines.push({ id: key('started'), text: `Its cure started: ${one.title}`, trace: null })
  if (one.endedAt && one.endedHow === 'undone')
    lines.push({ id: key('undone'), text: `Its cure was taken back: ${one.title}`, trace: null })
  return lines
}

/** A stretch of places lent beyond a project's own. */
export const lendLine = (stretch: { project: string; since: Date }, zone: string): TraceLine => ({
  id: id('lend', stretch.project, stretch.since.toISOString()),
  text: `${stretch.project} started using lent places at ${clockIn(stretch.since, zone)}`,
  trace: null,
})

export interface FaultSeen {
  id: string
  what: string
  since: Date
  endedAt: Date | null
}

const faultId = (fault: string, product: string, step: 'began' | 'ended'): Key => id('fault', step, fault, product)

export const faultBegan = (fault: FaultSeen, product: string, zone: string): TraceLine => ({
  id: faultId(fault.id, product, 'began'),
  text: `${fault.what.replace(/\.$/, '')} since ${clockIn(fault.since, zone)}`,
  trace: { fault: fault.id },
})

export const faultEnded = (fault: FaultSeen & { endedAt: Date }, product: string, zone: string): TraceLine => ({
  id: faultId(fault.id, product, 'ended'),
  text: `Ended at ${clockIn(fault.endedAt, zone)}: ${fault.what}`,
  trace: { fault: fault.id },
})

/** The line that must be there for a fault's end to be worth one. */
export const beganId = (fault: string, product: string): Key => faultId(fault, product, 'began')

/** What became of an Issue put next; null: the offer still stands. */
export function offerBecame(
  issue: {
    shippedAt: Date | null
    closedAt: Date | null
    /** false: the entry of the queue is no longer the one the line announced */
    same: boolean
    endedAt: Date | null
    endedHow: string | null
  },
  zone: string,
): string | null {
  const at = (date: Date) => clockIn(date, zone)
  if (issue.shippedAt) return `Built at ${at(issue.shippedAt)}`
  if (issue.closedAt) return `Closed at ${at(issue.closedAt)}`
  if (!issue.same) return 'No longer next'
  if (!issue.endedAt) return null
  if (issue.endedHow === 'started') return `Started at ${at(issue.endedAt)}`
  if (issue.endedHow === 'undone') return `Taken back at ${at(issue.endedAt)}`
  return `No longer next since ${at(issue.endedAt)}`
}
