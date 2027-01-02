// A finder is a kind of finding a loop files (a probe, a kind of judgment, a friction pattern group). The first
// passes of a loop flood noise: the first friction pass filed 5 Issues of which 4 were noise, a probe 11 of 11.
// The outcomes of a finder's Issues are the evidence: a finder whose Issues are mostly dropped, cancelled or flat stops filing.

import type { IssueOutcome } from '@software-factory/contract'
import { recurs } from '../../kernel/recurring-findings.ts'
import { isNoiseFinding } from '../../kernel/workers.ts'
import type { Verdict } from './ledger.ts'

export type FindingLoop = 'friction' | 'hygiene' | 'selfwatch' | 'throughput' | 'retro' | 'telemetry' | 'basalt'

/** The ten newest decided Issues of the current epoch are judged: old history ages out, a long record does not mute a finder forever. */
export const FINDER_WINDOW = 10
/** Fewer decided Issues prove nothing: an unproven finder is never muted. */
export const MIN_DECIDED = 3
/** Muted when noise / window is strictly above this: exactly half noise is still a finder worth hearing from. */
const NOISE_SHARE = 0.5
/** A muted finder is asked again this long after its last Issue closed. */
export const MUTE_MS = 14 * 86_400_000

/** A subject (one finding key in one repo) the finder filed this often within `HOLD_WINDOW_MS` is held: it files no third. */
const HOLD_AFTER = 2
export const HOLD_WINDOW_MS = 7 * 86_400_000

/**
 * One Issue a finder filed; `closedAt` and `outcome` are null while it is open. `verdict` is what its figure did once read
 * again (null: not yet); `repo` and `keys` are the repo and the finding keys of the finder it carries.
 */
export interface FinderIssue {
  issue: string
  filedAt: Date
  closedAt: Date | null
  outcome: IssueOutcome | null
  verdict: Verdict | null
  repo: string
  keys: readonly string[]
}

/** A subject the finder may not file for until `until`. */
export interface FinderHold {
  repo: string
  /** the finding key */
  subject: string
  until: Date
}

/** `open` files freely, `probation` files one Issue at a time (a finder with no closed Issue, or one that was muted), `muted` files nothing. */
export type FinderStatus = 'open' | 'probation' | 'muted'

export interface FinderVerdict {
  status: FinderStatus
  /** decided Issues in the judged window */
  decided: number
  noise: number
  /** noise / decided; null with nothing decided */
  share: number | null
  /** Issues of the finder not closed yet */
  open: number
  /** when a muted finder is asked again; null unless the window is over the share */
  mutedUntil: Date | null
  /** subjects held: filed `HOLD_AFTER` times within `HOLD_WINDOW_MS` */
  held: FinderHold[]
  /** on probation: Issues closed done whose figure has not been read again; the next one waits for the verdict */
  unread: number
}

/** Keys that are a finder of their own: a new rule on a probe that has a record proves itself first, one Issue at a time. */
export const OWN_FINDERS: ReadonlySet<string> = new Set(['ci:landing'])

/**
 * A judgment finding belongs to the finder of its kind (`judgment:stale`), a recurring one and one of `OWN_FINDERS` to its own
 * key; any other key by its first segment (`links:docs/x.md` is `links`).
 */
export function finderOf(loop: FindingLoop, key: string): string {
  if (loop === 'hygiene' && (recurs(key) || OWN_FINDERS.has(key))) return key
  const parts = key.split(':')
  if (loop === 'hygiene' && parts[0] === 'judgment') return parts.slice(0, 2).join(':')
  return parts[0] ?? key
}

const isNoise = isNoiseFinding

/** Conditions that read the host itself: a dropped Issue says nothing of the host, so it neither mutes nor holds them. */
const HOST_STATE_FINDERS: ReadonlySet<string> = new Set([
  'load_over_ceiling',
  'swap_growth',
  'capacity_lock',
  'step_host_hold',
])

/** The Issues a finder is judged by. */
export const judgedIssues = (finder: string, issues: readonly FinderIssue[]): readonly FinderIssue[] =>
  HOST_STATE_FINDERS.has(finder)
    ? issues.filter((issue) => issue.outcome !== 'dropped' && issue.outcome !== 'cancelled')
    : issues

const noiseShare = (window: readonly FinderIssue[]): number | null => {
  const judged = window.slice(-FINDER_WINDOW)
  return judged.length === 0 ? null : judged.filter(isNoise).length / judged.length
}

const overShare = (window: readonly FinderIssue[]): boolean => {
  const share = noiseShare(window)
  return share !== null && Math.min(window.length, FINDER_WINDOW) >= MIN_DECIDED && share > NOISE_SHARE
}

const closedMs = (issue: FinderIssue): number => issue.closedAt?.getTime() ?? 0

/** The subjects filed `HOLD_AFTER` times within `HOLD_WINDOW_MS` of `now`, each held until the older of its two newest Issues ages out. */
function holdsOf(issues: readonly FinderIssue[], now: Date): FinderHold[] {
  const filed = new Map<string, { repo: string; subject: string; at: number[] }>()
  for (const issue of issues) {
    if (now.getTime() - issue.filedAt.getTime() >= HOLD_WINDOW_MS) continue
    for (const subject of issue.keys) {
      const id = `${issue.repo}\u0000${subject}`
      const entry = filed.get(id) ?? { repo: issue.repo, subject, at: [] }
      entry.at.push(issue.filedAt.getTime())
      filed.set(id, entry)
    }
  }
  return [...filed.values()]
    .flatMap((entry) => {
      const newest = entry.at.toSorted((a, b) => b - a)
      const second = newest[HOLD_AFTER - 1]
      return second === undefined
        ? []
        : [{ repo: entry.repo, subject: entry.subject, until: new Date(second + HOLD_WINDOW_MS) }]
    })
    .toSorted((a, b) => (a.repo + a.subject < b.repo + b.subject ? -1 : 1))
}

/**
 * The state of a finder from its Issues. A finder with no closed Issue is on probation: one open Issue at a time. The window
 * restarts when an Issue filed on probation (the whole mute after the last close) closes done and its figure is not read as flat or
 * worse (unmeasured counts): what came before it is forgiven, so a finder that proved itself starts clean.
 */
export function verdictOf(issues: readonly FinderIssue[], now: Date): FinderVerdict {
  const decided = issues
    .filter((i) => i.outcome !== null && i.closedAt !== null)
    .sort((a, b) => closedMs(a) - closedMs(b) || (a.issue < b.issue ? -1 : a.issue > b.issue ? 1 : 0))
  let window: FinderIssue[] = []
  // Issues filed on probation that closed done and wait for their figure: neither forgiving the finder nor muting it again yet.
  // A figure still unread `MUTE_MS` after the close is not coming (its probe is gone): the Issue counts as unmeasured, not noise.
  const unread: FinderIssue[] = []
  for (const next of decided) {
    const last = window[window.length - 1]
    const onProbation =
      last !== undefined &&
      overShare(window) &&
      next.outcome === 'done' &&
      next.filedAt.getTime() >= closedMs(last) + MUTE_MS
    if (onProbation && next.verdict === null && now.getTime() - closedMs(next) < MUTE_MS) unread.push(next)
    else window = onProbation && !isNoise(next) ? [next] : [...window, next]
  }
  const judged = window.slice(-FINDER_WINDOW)
  const noise = judged.filter(isNoise).length
  const open = issues.filter((i) => i.outcome === null).length
  const base = {
    decided: judged.length,
    noise,
    share: noiseShare(window),
    open,
    held: holdsOf(issues, now),
    unread: unread.length,
  }
  const last = window[window.length - 1]
  if (last === undefined) return { ...base, status: 'probation', mutedUntil: null }
  if (!overShare(window)) return { ...base, status: 'open', mutedUntil: null }
  const mutedUntil = new Date(closedMs(last) + MUTE_MS)
  return { ...base, status: now.getTime() < mutedUntil.getTime() ? 'muted' : 'probation', mutedUntil }
}

/** The verdict of a finder that filed nothing yet: on probation like any finder with no closed Issue. */
export const NEW_FINDER: FinderVerdict = {
  status: 'probation',
  decided: 0,
  noise: 0,
  share: null,
  open: 0,
  mutedUntil: null,
  held: [],
  unread: 0,
}

/**
 * A muted finder files nothing; so does one held for the subject (`repo`, finding `key`). One on probation files a single
 * Issue, and none while another of its Issues is open.
 */
export function mayFile(
  verdict: FinderVerdict,
  subject: { repo: string; key: string },
  filedThisPass: boolean,
): boolean {
  if (verdict.status === 'muted') return false
  if (verdict.held.some((hold) => hold.repo === subject.repo && hold.subject === subject.key)) return false
  if (verdict.status === 'open') return true
  return verdict.open === 0 && verdict.unread === 0 && !filedThisPass
}
