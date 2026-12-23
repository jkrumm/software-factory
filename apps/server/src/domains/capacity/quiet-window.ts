import type { IssueId } from '../../kernel/ids.ts'
import type { OwnerActor } from '../../kernel/events.ts'

/**
 * A quiet window of the dev host, set by the owner to measure on an idle machine: from `QUIET_LEAD_IN_MS` before
 * `startsAt` nothing new starts on the host, and until `endsAt` only one lead of `project` runs.
 */
export interface QuietWindow {
  project: string
  startsAt: Date
  endsAt: Date
  setAt: Date
  setBy: OwnerActor
  reason: string | null
}

/** How long before the start admission closes, so running turns and test steps have ended when the window opens. */
export const QUIET_LEAD_IN_MS = 30 * 60_000

/** How far ahead a window may start. */
export const QUIET_AHEAD_MAX_MS = 30 * 86_400_000

/** `closing`: the lead-in; `open`: the window itself; null: it holds nothing now. */
export function quietPhase(window: QuietWindow | null | undefined, now: Date): 'closing' | 'open' | null {
  if (!window) return null
  const at = now.getTime()
  if (at >= window.endsAt.getTime() || at < window.startsAt.getTime() - QUIET_LEAD_IN_MS) return null
  return at < window.startsAt.getTime() ? 'closing' : 'open'
}

const words = (window: QuietWindow): string =>
  `quiet window of ${window.project}, ${window.startsAt.toISOString()} to ${window.endsAt.toISOString()}`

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
