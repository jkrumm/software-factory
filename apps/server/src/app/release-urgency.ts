import type { ReleaseUrgency } from '@software-factory/contract'
import type { VerdictStore } from '../domains/quality/cause.ts'
import type { QualityStore } from '../domains/quality/store.ts'
import type { Issue } from '../domains/work/issue.ts'
import type { IssueId } from '../kernel/ids.ts'
import { ok } from '../kernel/result.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/**
 * Why the release that carries this Issue's ship may not wait for the timer (`ShipDeps.urgency`): an incident, a fix the
 * scanner calls security, or an Issue whose earlier change a red batch sent back. A read that fails is no urgency: the
 * change then leaves with the timer, and the ship is not refused for it.
 */
export async function releaseUrgencyOf(
  uow: UnitOfWork<{
    quality: Pick<QualityStore, 'view'>
    verdicts: Pick<VerdictStore, 'askedBack'>
    reads: { securityFixIssues(): Promise<IssueId[]> }
  }>,
  { issue, repo }: { issue: Issue; repo: string },
): Promise<ReleaseUrgency | null> {
  if (issue.kind === 'incident') return 'incident'
  const read = await uow.run(async ({ quality, verdicts, reads }) => {
    if ((await reads.securityFixIssues()).includes(issue.id)) return ok('security' as const)
    const back = await verdicts.askedBack(repo)
    if (back.size === 0) return ok(null)
    const shipped = (await quality.view(issue.id)).ships.flatMap((ship) =>
      ship.evidence.flatMap((one) =>
        one.kind === 'commits' ? [...one.payload.commits, one.payload.mergedSha, one.payload.landedAt] : [],
      ),
    )
    return ok(shipped.some((sha) => sha && back.has(sha)) ? ('taken_back' as const) : null)
  })
  return read.ok ? read.value : null
}
