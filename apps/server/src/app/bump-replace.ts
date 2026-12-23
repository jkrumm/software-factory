import { bumpOf, compareVersions } from '../kernel/bump-title.ts'
import type { Issue } from '../domains/work/issue.ts'
import { replay } from '../domains/work/machine.ts'
import { type IssueId, issueNumber } from '../kernel/ids.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import { cancelIn } from './issue-owner.ts'
import type { IssueWriteError } from './issues.ts'
import { supersedeIn } from './planning-chain.ts'
import type { PlanningDeps, PlanningError, PlanningStores } from './planning-deps.ts'

interface Filed {
  issue: Issue
  /** the signal source that filed it; null for any other filing */
  source: string | null
}

async function filedIssue(stores: PlanningStores, id: IssueId): Promise<Filed | null> {
  const history = await stores.work.history(id)
  if (!history) return null
  const payload = history.find((event) => event.kind === 'filed')?.payload as
    | { filer?: { source?: string } }
    | undefined
  return { issue: replay(id, history), source: payload?.filer?.source ?? null }
}

/**
 * A release files a new bump Issue per consumer: an older bump of the same package that the same source filed into the
 * same repo, with no lead yet, is cancelled and its dependents move to the new one, as `issue cancel --by` does. A bump
 * a lead has started stays. Returns the Issues it cancelled.
 */
export function replaceOlderBumps(
  deps: PlanningDeps,
  by: IssueId,
): Promise<Result<IssueId[], IssueWriteError | PlanningError | PortError>> {
  return deps.uow.run<IssueId[], IssueWriteError | PlanningError>(async (stores) => {
    await stores.capacity.lock()
    const newer = await filedIssue(stores, by)
    const bump = newer && bumpOf(newer.issue.title)
    // a release's own signal only: what a person asked for is never cancelled by a newer ask
    if (!newer?.source?.startsWith('agent:') || !bump?.version) return ok([])
    const replaced: IssueId[] = []
    for (const row of await stores.reads.open()) {
      if (row.id === by || row.repo !== newer.issue.repo) continue
      const older = await filedIssue(stores, row.id)
      if (!older || older.source !== newer.source || older.issue.attempt > 0) continue
      const old = bumpOf(older.issue.title)
      if (!old?.version || old.pkg !== bump.pkg || compareVersions(old.version, bump.version) >= 0) continue
      const reason = `superseded bump: Issue ${issueNumber(by)} bumps ${bump.pkg} to ${bump.version}`
      const cancelled = await cancelIn(stores.work, deps, {
        issueId: row.id,
        reason,
        actor: 'factory',
        call: `bump-${issueNumber(by)}`,
      })
      if (!cancelled.ok) return err(cancelled.error)
      if (cancelled.value.event.result === 'refused') continue
      const moved = await supersedeIn(stores, deps, { issue: row.id, by, reason, actor: 'factory' })
      if (!moved.ok) return err(moved.error)
      replaced.push(row.id)
    }
    return ok(replaced)
  })
}
