import type { Key } from '../../kernel/keys.ts'

/**
 * The lines the factory leaves in a chat about what it did by itself (kind `note`): they wake nobody and raise no dot.
 * A line's id is the event's key, so an event is one line however often it is read. Pure.
 */

export const TRACE_IDS = 'trace:'

/** What a line is about, so a read can say how it stands. */
export interface Trace {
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
