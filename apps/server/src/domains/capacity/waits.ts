/**
 * What a queued Issue waits for, kept as intervals (`factory.queue_intervals`): the rules that turn one admission look into
 * the changes to the stored intervals. Pure: the stored open intervals and the look are passed in.
 */

import { PLACES_MARK } from '../../kernel/places.ts'
import { countKinds, type Held, heldByCapacity, type RefusalKind } from '../../kernel/refusals.ts'

/** The interval an Issue has open. */
export interface OpenWait {
  id: number
  issue: string
  kind: string
  message: string
}

/** One queued Issue of the look, with the reason it stays queued. */
export interface SeenWait {
  issue: string
  /** the project name its repo is stored as */
  project: string
  kind: string
  message: string
}

export interface WaitPlan {
  /** the open intervals that end at the look: the Issue left the queue, or its reason changed (`sameWait`) */
  close: number[]
  /** the intervals that begin at the look: a newly queued Issue, or one whose reason changed */
  start: SeenWait[]
}

/**
 * The same wait: the same kind, and for a claim the same cause, the repo's places count or its file's `leads:` (only the
 * latter is the owner's setting, which the retro reports).
 */
const sameWait = (open: OpenWait, seen: SeenWait | undefined): boolean =>
  seen?.kind === open.kind && seen.message.includes(PLACES_MARK) === open.message.includes(PLACES_MARK)

/** An Issue's interval ends when it is no longer queued for a reason, and a new one begins only when the wait changes. */
export function planWaits(open: readonly OpenWait[], seen: readonly SeenWait[]): WaitPlan {
  const byIssue = new Map(seen.map((s) => [s.issue, s]))
  const openByIssue = new Map(open.map((o) => [o.issue, o]))
  return {
    close: open.filter((o) => !sameWait(o, byIssue.get(o.issue))).map((o) => o.id),
    start: seen.filter((s) => {
      const before = openByIssue.get(s.issue)
      return before === undefined || !sameWait(before, s)
    }),
  }
}

/** The samples of the reasons are taken this far apart at least (`factory.wait_samples`). */
export const SAMPLE_EVERY_MS = 5 * 60_000

/** The samples are kept this long. */
export const SAMPLES_KEEP_MS = 30 * 86_400_000

/** One row of a sample: a kind of one project, or a mark for the whole look (`project` empty). */
export interface SampleRow {
  kind: RefusalKind | 'total' | 'quiet'
  project: string
  first: number
  any: number
}

/**
 * The rows of one sample: per project and kind, one `total` with every Issue a capacity rule holds (0 included, so
 * "nothing waits" differs from "not sampled"), and a `quiet` one while a quiet window is set.
 */
export function sampleRows(waiting: readonly Held[], quiet: boolean): SampleRow[] {
  const held = heldByCapacity(waiting)
  const projects = [...new Set(held.map((w) => w.project))].sort()
  const rows: SampleRow[] = projects.flatMap((project) => {
    const own = held.filter((w) => w.project === project)
    // a drain is the owner's word: an Issue it holds first counts in its `drain` row only, never in the places of a
    // claim or a lane that it also holds
    const others = countKinds(own.filter((w) => w.first !== 'drain'))
      .filter((count) => count.kind !== 'drain')
      .map((count) => ({ ...count, project }))
    return [
      ...others,
      ...countKinds(own)
        .filter((count) => count.kind === 'drain')
        .map((count) => ({ ...count, project })),
    ]
  })
  const all = { project: '', first: held.length, any: held.length }
  rows.push({ kind: 'total', ...all })
  if (quiet) rows.push({ kind: 'quiet', ...all })
  return rows
}
