import { bumpOf, compareVersions } from '../kernel/bump-title.ts'
import { libraryProject } from '../domains/basalt/bumps.ts'
import { LIBRARIES } from '../domains/basalt/drift.ts'
import type { LeadStore } from '../domains/leads/ports.ts'
import type { Issue } from '../domains/work/issue.ts'
import { replay } from '../domains/work/machine.ts'
import { type IssueId, issueNumber } from '../kernel/ids.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import { cancelIn } from './issue-owner.ts'
import type { IssueWriteError } from './issues.ts'
import { supersedeIn } from './planning-chain.ts'
import type { PlanningDeps, PlanningError, PlanningStores } from './planning-deps.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/** The most signals of an Issue looked at: one with more was never a release's alone. */
const MAX_SIGNALS = 200

interface Filed {
  issue: Issue
  /** the signal source that filed it; null for any other filing */
  source: string | null
  /** someone noted or amended it under an actor of their own: the owner, his delegate or a member */
  touched: boolean
}

/** The bump a library's own release asked for: its title and the signal source of the project that publishes it. */
function releaseBump(filed: Filed): { pkg: string; version: string } | null {
  const bump = bumpOf(filed.issue.title)
  const library = LIBRARIES.find((one) => one === bump?.pkg)
  if (!bump?.version || !library || filed.source !== `agent:${libraryProject(library)}`) return null
  return { pkg: library, version: bump.version }
}

async function filedIssue(stores: PlanningStores, id: IssueId): Promise<Filed | null> {
  const history = await stores.work.history(id)
  if (!history) return null
  const payload = history.find((event) => event.kind === 'filed')?.payload as
    | { filer?: { source?: string } }
    | undefined
  const touched = history.some(
    (event) => (event.kind === 'noted' || event.kind === 'amended') && event.actor !== 'factory',
  )
  return { issue: replay(id, history), source: payload?.filer?.source ?? null, touched }
}

/**
 * A release files a new bump Issue per consumer: an older bump of the same package that the same release filed into the
 * same repo, with no lead yet and no one else's words on it, is cancelled and its dependents move to the new one, as
 * `issue cancel --by` does. A bump a lead has started stays. Returns the Issues it cancelled.
 */
export function replaceOlderBumps(
  deps: Omit<PlanningDeps, 'uow'> & { uow: UnitOfWork<PlanningStores & { leads: LeadStore }> },
  by: IssueId,
): Promise<Result<IssueId[], IssueWriteError | PlanningError | PortError>> {
  return deps.uow.run<IssueId[], IssueWriteError | PlanningError>(async (stores) => {
    await stores.capacity.lock()
    const newer = await filedIssue(stores, by)
    const bump = newer && releaseBump(newer)
    if (!newer || !bump) return ok([])
    const replaced: IssueId[] = []
    for (const row of await stores.reads.open()) {
      if (row.id === by || row.repo !== newer.issue.repo) continue
      const older = await filedIssue(stores, row.id)
      if (!older || older.issue.attempt > 0 || older.touched) continue
      const old = releaseBump(older)
      if (!old || old.pkg !== bump.pkg || compareVersions(old.version, bump.version) >= 0) continue
      const signals = await stores.leads.signalsOf(row.id, MAX_SIGNALS)
      if (signals.length >= MAX_SIGNALS || signals.some((signal) => signal.source !== newer.source)) continue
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
