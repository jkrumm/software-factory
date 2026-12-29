import { whenWords } from '@software-factory/contract'
import type { IssueId } from '../../kernel/ids.ts'
import type { OwnerActor } from '../../kernel/events.ts'

/**
 * A quiet window of the dev host, set by the owner to measure on an idle machine: from `QUIET_LEAD_IN_MS` before
 * `startsAt` nothing new starts on the host, and until `endsAt` only one lead of `project` runs. It opens before
 * `startsAt` once the host is quiet, and ends before `endsAt` once its project has nothing running (`quietNext`).
 */
export interface QuietWindow {
  project: string
  startsAt: Date
  endsAt: Date
  setAt: Date
  setBy: OwnerActor
  reason: string | null
  /** when it opened ahead of `startsAt`; `endsAt` was moved with it. Null: it opens at `startsAt` */
  openedAt: Date | null
  /** since when the lead-in has read quiet; null: it does not */
  quietSince: Date | null
  /** when its project first had a lead or step running in the open window */
  ranAt: Date | null
  /** since when its project has had none, after `ranAt`; null: it has one */
  idleSince: Date | null
  /** when it ended by itself */
  endedAt: Date | null
}

/** How long before the start admission closes, so running turns and test steps have ended when the window opens. */
export const QUIET_LEAD_IN_MS = 30 * 60_000

/** How long the lead-in must read quiet before the window opens early. */
const QUIET_OPEN_AFTER_MS = 2 * 60_000

/** The 1-minute load under which the host counts as quiet. */
const QUIET_LOAD_MAX = 6

/** How long the window's project has nothing running before the window ends. */
const QUIET_IDLE_END_MS = 5 * 60_000

/** How far ahead a window may start. */
export const QUIET_AHEAD_MAX_MS = 30 * 86_400_000

/** When the window opened, or will at the latest. */
export const quietOpening = (window: QuietWindow): Date => window.openedAt ?? window.startsAt

/** `closing`: the lead-in; `open`: the window itself; null: it holds nothing now. */
export function quietPhase(window: QuietWindow | null | undefined, now: Date): 'closing' | 'open' | null {
  if (!window || window.endedAt) return null
  const at = now.getTime()
  if (at >= window.endsAt.getTime() || at < window.startsAt.getTime() - QUIET_LEAD_IN_MS) return null
  return at < quietOpening(window).getTime() ? 'closing' : 'open'
}

/** What the host and the window's project were seen to do at one moment. */
export interface QuietObservation {
  /** a lead of another project is in a turn */
  otherTurn: boolean
  /** another project holds a test slot of the mini */
  otherSlot: boolean
  /** the 1-minute load; null: unread, which is not quiet */
  load: number | null
  /** a lead of the window's project is in a turn or waits on its own background work, or a step of it holds a slot */
  ownRunning: boolean
}

/**
 * The window after what was seen at `now`, the same object when nothing changed. In the lead-in, `QUIET_OPEN_AFTER_MS`
 * of quiet opens it, and its length counts from there. Open, it ends once its project ran something and then ran nothing
 * for `QUIET_IDLE_END_MS`; a project that never ran keeps it to its end.
 */
export function quietNext(window: QuietWindow, now: Date, seen: QuietObservation): QuietWindow {
  const phase = quietPhase(window, now)
  if (phase === 'closing') {
    const quiet = !seen.otherTurn && !seen.otherSlot && seen.load !== null && seen.load < QUIET_LOAD_MAX
    if (!quiet) return window.quietSince ? { ...window, quietSince: null } : window
    if (!window.quietSince) return { ...window, quietSince: now }
    if (now.getTime() - window.quietSince.getTime() < QUIET_OPEN_AFTER_MS) return window
    const length = window.endsAt.getTime() - window.startsAt.getTime()
    return { ...window, openedAt: now, endsAt: new Date(now.getTime() + length) }
  }
  if (phase !== 'open') return window
  if (seen.ownRunning) {
    if (window.ranAt && !window.idleSince) return window
    return { ...window, ranAt: window.ranAt ?? now, idleSince: null }
  }
  if (!window.ranAt) return window
  if (!window.idleSince) return { ...window, idleSince: now }
  if (now.getTime() - window.idleSince.getTime() < QUIET_IDLE_END_MS) return window
  return { ...window, endedAt: now }
}

const words = (window: QuietWindow): string =>
  `quiet window of ${window.project}, ${whenWords(quietOpening(window))} to ${whenWords(window.endsAt)}`

/** Why a test step of `project` (undefined: of no project) gets no slot now, or null. */
export function quietStepRefusal(
  window: QuietWindow | null | undefined,
  now: Date,
  project: string | undefined,
): string | null {
  const phase = quietPhase(window, now)
  if (!window || phase === null || (phase === 'open' && project === window.project)) return null
  return `${words(window)}: no test slot on the mini until it ends; end your turn, do not wait`
}

/**
 * Why a lead of `project` neither starts nor hears a note now, or null. In the open window the named project runs one
 * lead: the first of `holders` (its claims, oldest first), or any one while it has none.
 */
export function quietLeadRefusal(
  window: QuietWindow | null | undefined,
  now: Date,
  lead: { issue: IssueId; project: string; holders: readonly IssueId[] },
): string | null {
  const phase = quietPhase(window, now)
  if (!window || phase === null) return null
  if (phase === 'open' && lead.project === window.project) {
    const [first] = lead.holders
    if (first === undefined || first === lead.issue) return null
  }
  return `${words(window)}: no other lead starts or goes on until it ends`
}
