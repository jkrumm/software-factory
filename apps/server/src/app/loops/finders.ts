import type { Finder, FindersModel } from '@software-factory/contract'
import { HYGIENE_CATALOGUE } from '@software-factory/contract'
import {
  OWN_FINDERS,
  judgedIssues,
  verdictOf,
  type FinderIssue,
  type FinderVerdict,
} from '../../domains/improve/finders.ts'
import { figureName, READ_AFTER_DAYS } from '../../domains/improve/ledger.ts'
import { recurs } from '../../kernel/recurring-findings.ts'
import { FINDING_KINDS } from '../../domains/improve/selfwatch-model.ts'
import type { LoopReads } from './stores.ts'

const ORDER = { muted: 0, probation: 1, open: 2 } as const
const by = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

const SELFWATCH_FINDERS: ReadonlySet<string> = new Set(FINDING_KINDS)
const HYGIENE_FINDERS: ReadonlySet<string> = new Set(HYGIENE_CATALOGUE.map((entry) => entry.name))

/**
 * Whether code still files for this finder: a ledger row of the friction loop (which files no finding any more), a removed
 * selfwatch condition or a removed hygiene probe stays in the table and out of the read.
 */
export function finderExists(loop: string, finder: string): boolean {
  if (loop === 'friction') return false
  if (loop === 'selfwatch') return SELFWATCH_FINDERS.has(finder)
  if (loop === 'hygiene')
    return finder.startsWith('judgment:') || recurs(finder) || OWN_FINDERS.has(finder) || HYGIENE_FINDERS.has(finder)
  return true
}

/** The loops that file whatever their Issues came to (no `readGate`): never on probation, muted or held. */
const UNGATED: ReadonlySet<string> = new Set(['basalt'])

/** What became of a finder's figures: an Issue's verdict is its best key's; one with none is not read yet and counts in no column. */
function verdictCounts(issues: readonly FinderIssue[]) {
  const count = (verdict: FinderIssue['verdict']): number => issues.filter((issue) => issue.verdict === verdict).length
  const moved = count('moved')
  const flat = count('flat')
  const worse = count('worse')
  return { measured: moved + flat + worse, moved, flat, worse, unmeasured: count('unmeasured') }
}

/** A finder's verdict as it acts on filing: one with no gate (`UNGATED`, a recurring key) is never muted or held. */
export function statusOf(
  entry: { loop: string; class: string; issues: readonly FinderIssue[] },
  now: Date,
): FinderVerdict {
  const judged = verdictOf(judgedIssues(entry.class, entry.issues), now)
  return UNGATED.has(entry.loop) || recurs(entry.class)
    ? { ...judged, status: 'open', mutedUntil: null, held: [] }
    : judged
}

/**
 * Every finder the hygiene, self-watch, throughput, telemetry-review and basalt-drift loops file for in code and have filed for, with its verdict
 * (muted first), the figure it is judged by and what became of that figure. `cost` prices the lead sessions of Issues in
 * list dollars (null: the usage schema cannot be read); once it answers null the rest are not asked, and no finder fails the read.
 */
export async function finders(
  reads: Pick<LoopReads, 'allClassIssues'>,
  now: Date,
  options: { cost: (issues: readonly string[]) => Promise<number | null> },
): Promise<FindersModel> {
  const all = await reads.allClassIssues()
  const finders: Finder[] = []
  const live = all.filter((e) => finderExists(e.loop, e.class))
  // all of them at once first: `cost` finds each session once, and a finder's dollars are then a sum in memory
  let priced = (await options.cost(live.flatMap((e) => e.issues.map((issue) => issue.issue)))) !== null
  for (const entry of live) {
    const verdict = statusOf(entry, now)
    const dollars = priced ? await options.cost(entry.issues.map((issue) => issue.issue)) : null
    if (dollars === null) priced = false
    finders.push({
      loop: entry.loop,
      finder: entry.class,
      status: verdict.status,
      issues: entry.issues.length,
      decided: verdict.decided,
      noise: verdict.noise,
      share: verdict.share,
      open: verdict.open,
      mutedUntil: verdict.mutedUntil?.toISOString() ?? null,
      held: verdict.held.map((hold) => ({ repo: hold.repo, subject: hold.subject, until: hold.until.toISOString() })),
      figure: figureName(entry.loop, entry.class),
      readAfterDays: READ_AFTER_DAYS[entry.loop],
      ...verdictCounts(entry.issues),
      dollars,
    })
  }
  finders.sort((a, b) => ORDER[a.status] - ORDER[b.status] || by(a.loop, b.loop) || by(a.finder, b.finder))
  return { at: now.toISOString(), finders }
}
