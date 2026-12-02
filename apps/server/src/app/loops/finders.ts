import type { Finder, FindersModel } from '@software-factory/contract'
import { HYGIENE_CATALOGUE } from '@software-factory/contract'
import { verdictOf } from '../../domains/improve/finders.ts'
import { FINDING_KINDS } from '../../domains/improve/selfwatch-model.ts'
import type { LoopReads } from './stores.ts'

const ORDER = { muted: 0, probation: 1, open: 2 } as const
const by = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

const SELFWATCH_FINDERS: ReadonlySet<string> = new Set(FINDING_KINDS)
const HYGIENE_FINDERS: ReadonlySet<string> = new Set(HYGIENE_CATALOGUE.map((entry) => entry.name))

/** Whether code still files for this finder: a ledger row of a removed selfwatch condition or hygiene probe stays in the table and out of the read. */
function exists(loop: string, finder: string): boolean {
  if (loop === 'selfwatch') return SELFWATCH_FINDERS.has(finder)
  if (loop === 'hygiene') return finder.startsWith('judgment:') || HYGIENE_FINDERS.has(finder)
  return true
}

/**
 * Every finder the friction, hygiene, self-watch and throughput loops file for in code and have filed for, with its verdict: muted first.
 */
export async function finders(reads: Pick<LoopReads, 'allClassIssues'>, now: Date): Promise<FindersModel> {
  const all = await reads.allClassIssues()
  const finders: Finder[] = all
    .filter((entry) => exists(entry.loop, entry.class))
    .map((entry) => {
      const verdict = verdictOf(entry.issues, now)
      return {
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
      }
    })
  finders.sort((a, b) => ORDER[a.status] - ORDER[b.status] || by(a.loop, b.loop) || by(a.finder, b.finder))
  return { at: now.toISOString(), finders }
}
