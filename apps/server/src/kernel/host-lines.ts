/**
 * The two health lines about the host's capacity, as rules over stored facts: a step host that gives nothing while the
 * mini's steps wait, and connections standing in line for the capacity lock. Here because the read that shows them
 * (`read/host-lines.ts`) and the self-watch that files the second both ask these.
 */
import { whenWords } from '@software-factory/contract'
import { DISK_FULL_PCT, hostLabel, MAC_DISK_MIN_FREE_BYTES } from './step-hosts.ts'

/** A step host that has offered nothing this long, while the mini's steps wait, is a line. */
export const STEP_HOST_IDLE_MS = 12 * 3_600_000
/** The mini's median slot wait over the same window above which an idle step host costs something. */
const STEP_HOST_WAIT_MS = 30_000
/** Reasons that say the machine is with the owner, not broken: no line. */
const SILENT_REASONS: readonly string[] = ['away', 'battery']
/** A host state not written for this long is of a host that is no longer configured, or of a stopped host loop. */
export const STEP_HOST_STATE_FRESH_MS = 10 * 60_000

/** The reason a host's state carries while its docker disk is over `DISK_FULL_PCT`: a line at once. */
export const DISK_FULL_REASON = 'disk-full'
/** The reason while a MacBook's own disk is under `MAC_DISK_MIN_FREE_BYTES`: a line at once, only he frees it. */
export const MAC_DISK_REASON = 'mac-disk-low'

/** One step host at one minute: whether it gives a slot, whether it answered, and why it says it gives none. */
export interface StepHostSample {
  host: string
  offering: boolean
  answered: boolean
  /** how many steps it takes at once; absent: no fixed count, or it did not answer */
  offered?: number | undefined
  /** its 1-minute load and core count at this answer; absent when it did not answer */
  load?: number | undefined
  cores?: number | undefined
  /** the share of its cores busy at this answer; absent when it did not answer or does not say */
  busyPct?: number | undefined
  reasons: readonly string[]
}

/** One step host as the host loop last left it (`factory.step_host_state`). */
export interface StepHostState {
  host: string
  /** since when it has given no slot; null: it gives one now */
  idleSince: Date | null
  /** the words of its last answer on why */
  reasons: readonly string[]
  /** whether the newest sample got an answer */
  answered: boolean
}

export function stepHostLineText(state: StepHostState, miniWaitP50Ms: number | null, now: Date): string | null {
  const { idleSince, reasons, answered, host } = state
  if (idleSince === null) return null
  if (answered && reasons.includes(DISK_FULL_REASON))
    return `Step host ${hostLabel(host)}: its docker disk is over ${DISK_FULL_PCT} % full, it takes no step (since ${whenWords(idleSince)} it gave no slot)`
  if (answered && reasons.includes(MAC_DISK_REASON))
    return `Step host ${hostLabel(host)}: its own disk has under ${MAC_DISK_MIN_FREE_BYTES / 1000 ** 3} GB free, it takes no step (since ${whenWords(idleSince)} it gave no slot)`
  if (now.getTime() - idleSince.getTime() < STEP_HOST_IDLE_MS) return null
  if (miniWaitP50Ms === null || miniWaitP50Ms <= STEP_HOST_WAIT_MS) return null
  if (reasons.some((reason) => SILENT_REASONS.includes(reason))) return null
  const said = reasons.join(', ')
  const why = answered ? said || 'no reason given' : `no answer${said === '' ? '' : `, last said ${said}`}`
  return `Step host ${hostLabel(host)}: no slot since ${whenWords(idleSince)} (${why}); the mini's slot wait p50 is ${Math.round(miniWaitP50Ms / 1000)} s`
}

/** This many connections waiting on the capacity lock is a jam. */
export const LOCK_WAITERS_MIN = 3
/** A jam stands once this many minute samples in a row show it. */
export const LOCK_SAMPLES = 10
const LOCK_FRESH_MS = 3 * 60_000
/** Two minute samples further apart than this are not consecutive. */
const LOCK_GAP_MS = 150_000

export interface LockSample {
  at: Date
  /** null or absent: not read that minute */
  waiters?: number | null | undefined
}

/** The jam that stands now: the newest run of samples over the line, long enough and fresh; else null. */
export function lockJam(samples: readonly LockSample[], now: Date): { since: Date; waiters: number } | null {
  const ordered = samples.toSorted((a, b) => a.at.getTime() - b.at.getTime())
  const run: { at: Date; waiters: number }[] = []
  for (const { at, waiters } of ordered) {
    const previous = run.at(-1)
    if (previous && at.getTime() - previous.at.getTime() > LOCK_GAP_MS) run.length = 0
    if (waiters == null || waiters < LOCK_WAITERS_MIN) run.length = 0
    else run.push({ at, waiters })
  }
  const [first] = run
  const last = run.at(-1)
  if (!first || !last || run.length < LOCK_SAMPLES || now.getTime() - last.at.getTime() > LOCK_FRESH_MS) return null
  return { since: first.at, waiters: last.waiters }
}
