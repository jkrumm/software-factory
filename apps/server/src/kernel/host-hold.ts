/**
 * A step host whose runs end before the step starts (the install, the image, ssh, docker) is held: after `HOLD_AFTER_PROJECTS`
 * projects' runs ended so with none starting between, it gets no step for `HOLD_MS`, then one at a time as a trial. A run
 * that starts its command clears the faults up to that moment. Per host, and over different projects: one project's broken lockfile or
 * Dockerfile must not close the host for the others.
 */
const HOLD_AFTER_PROJECTS = 2
export const HOLD_MS = 10 * 60_000
/** A hold this old is a host somebody has to repair (the self-watch's finding). */
export const HOLD_FINDING_MS = 30 * 60_000

/** One run that ended before its step started, of those since the host last started one. */
export interface HostStartFault {
  host: string
  at: Date
  project: string
  error: string
}

export interface HostHold {
  host: string
  /** when the streak first held the host: stable for the whole episode */
  since: Date
  /** no step before this; after it, one at a time */
  until: Date
  /** the runs that ended so */
  ends: number
  /** the newest one's last error, one line */
  error: string
}

/** The hold on `host` by its faults (oldest first, any host); null: none. */
export function hostHold(faults: readonly HostStartFault[], host: string): HostHold | null {
  const own = faults.filter((fault) => fault.host === host)
  const projects = new Set<string>()
  const since = own.find((fault) => projects.add(fault.project).size >= HOLD_AFTER_PROJECTS)?.at
  const last = own.at(-1)
  if (since === undefined || last === undefined) return null
  return { host, since, until: new Date(last.at.getTime() + HOLD_MS), ends: own.length, error: last.error }
}

/** The hold as a waiter's line and `capacity get` say it: it changes only when the hold does, never with the clock alone. */
export function holdWords(hold: HostHold, label: string, now: Date): string {
  const next = now < hold.until ? `no step before ${whenWords(hold.until)}` : 'one step at a time on trial'
  return `${label} is held after ${hold.ends} runs ended before the step started, ${next} (last: ${hold.error})`
}
import { whenWords } from '@software-factory/contract'
import { hostLabel } from './step-hosts.ts'

/**
 * Why a held host takes no step of a new caller now: none until the hold ends, then one at a time, so an empty host takes
 * a trial. Undefined: it takes steps.
 */
export function heldHostWhy(
  faults: readonly HostStartFault[],
  { host, holding, now }: { host: string; holding: number; now: Date },
): string | undefined {
  const hold = hostHold(faults, host)
  if (hold === null || (now >= hold.until && holding === 0)) return undefined
  return holdWords(hold, hostLabel(host), now)
}
