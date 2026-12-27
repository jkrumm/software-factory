/**
 * What the room behind the limit counts from an hour's parts (plan row overview/ov-limit-room): each other limit's figure
 * of the same hour, and the hours each limit held. Pure.
 */

import {
  CURE_LIMITS,
  type CureLimitKind,
  type LimitKind,
  type LimitParts,
  limitNowWords,
} from '@software-factory/contract'

const WAITING_KINDS: Partial<Record<CureLimitKind, readonly string[]>> = {
  memory: ['memory'],
  accounts: ['window'],
  places: ['claim', 'lane'],
  processor: ['load', 'tests'],
  ramp: ['aim', 'boot'],
}

const issues = (n: number): string => (n === 1 ? '1 Issue in line' : `${n} Issues in line`)

function figureOf(kind: CureLimitKind, parts: LimitParts): string {
  if (kind === 'merge')
    return parts.merge ? `held ${Math.round(parts.merge.minutes)} min of the hour while others waited` : 'never full'
  if (kind === 'ci')
    return parts.ci.minutesAtCap > 0
      ? `${Math.round(parts.ci.minutesAtCap)} min at its ${parts.ci.cap} jobs`
      : `never at its ${parts.ci.cap} jobs`
  const held = (WAITING_KINDS[kind] ?? []).reduce((sum, one) => sum + (parts.kinds[one]?.first ?? 0), 0)
  if (held === 0 || parts.sets === 0) return 'held nothing'
  const mean = held / parts.sets
  return mean < 1 ? 'held less than 1 Issue in line' : `held ${issues(Math.round(mean))}`
}

/** Each limit but `own` with its figure of the hour. */
export function restOf(own: LimitKind, parts: LimitParts): { kind: CureLimitKind; words: string; figure: string }[] {
  if (parts.sets === 0) return []
  return CURE_LIMITS.filter((kind) => kind !== own).map((kind) => ({
    kind,
    words: limitNowWords(kind),
    figure: figureOf(kind, parts),
  }))
}

/** A limit that names nothing that holds: no hours of it are counted. */
const NO_LIMIT: ReadonlySet<LimitKind> = new Set(['idle', 'quiet', 'unknown'])

/** The hours each limit held, the most first. */
export function heldTotals(kinds: readonly (LimitKind | null)[]): { kind: LimitKind; words: string; hours: number }[] {
  const hours = new Map<LimitKind, number>()
  for (const kind of kinds) if (kind && !NO_LIMIT.has(kind)) hours.set(kind, (hours.get(kind) ?? 0) + 1)
  return [...hours]
    .map(([kind, n]) => ({ kind, words: limitNowWords(kind), hours: n }))
    .toSorted((a, b) => b.hours - a.hours || a.kind.localeCompare(b.kind))
}

/** The words a change's `limit` field may carry for each kind. */
const LIMIT_ALIASES: Partial<Record<LimitKind, readonly string[]>> = {
  memory: ['memory'],
  accounts: ['accounts', 'window', 'account'],
  places: ['places', 'slots', 'place'],
  merge: ['merge'],
  ci: ['ci'],
  processor: ['processor', 'cpu'],
  ramp: ['ramp', 'pace'],
}

/** Whether a change's free `limit` text names this kind: its first word, or `<kind>:<project>`. */
function namesLimit(text: string | null, kind: LimitKind): boolean {
  const first = text
    ?.toLowerCase()
    .split(/[^a-z]+/)
    .find(Boolean)
  return first !== undefined && (LIMIT_ALIASES[kind] ?? []).includes(first)
}

/**
 * Whether a change was tried against this limit. One whose Issue cures it counts whatever repo it was built in; one that
 * only names the kind counts for the project its `<kind>:<project>` names, else for the project it was made in.
 */
export function triedAgainst(
  change: { issue: string | null; limit: string | null; project: string | null; figure: string | null },
  limit: { kind: LimitKind; project: string | null },
  cures: ReadonlySet<string>,
): boolean {
  // an order names no figure: it moved a place in line or a switch and there is nothing it was tried against
  if (change.figure === '') return false
  if (change.issue !== null && cures.has(change.issue)) return true
  if (!namesLimit(change.limit, limit.kind)) return false
  const project = change.limit?.split(':')[1]?.trim() || change.project
  return limit.project === null || project === null || project === limit.project
}
