import { bumpOf, carriesWords, compareVersions } from '../kernel/bump-title.ts'
import { libraryProject } from '../domains/basalt/bumps.ts'
import { LIBRARIES } from '../domains/basalt/drift.ts'
import type { MergeWindowHolder } from '../domains/improve/ports.ts'
import type { LeadStore } from '../domains/leads/ports.ts'
import type { Issue } from '../domains/work/issue.ts'
import { replay } from '../domains/work/machine.ts'
import { type IssueId, issueNumber } from '../kernel/ids.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import { kindAttrs, reportLine } from '../kernel/telemetry.ts'
import { cancelIn } from './issue-owner.ts'
import type { IssueWriteError } from './issues.ts'
import { supersedeIn } from './planning-chain.ts'
import type { PlanningDeps, PlanningError, PlanningStores } from './planning-deps.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/** The most signals of an Issue looked at: one with this many or more was never a release's alone. */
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
  return { issue: replay(id, history), source: payload?.filer?.source ?? null, touched: history.some(carriesWords) }
}

type Stores = PlanningStores & { leads: LeadStore }

/** An older bump the new one may replace, with the worktrees its leads ran in: none when no lead ever had it. */
interface Candidate {
  id: IssueId
  attempt: number
  worktrees: string[]
}

async function candidate(stores: Stores, by: IssueId, id: IssueId): Promise<Candidate | null> {
  const newer = await filedIssue(stores, by)
  const bump = newer && releaseBump(newer)
  if (!newer || !bump) return null
  const older = await filedIssue(stores, id)
  if (!older || older.touched || older.issue.repo !== newer.issue.repo) return null
  // shipped at least once: the change is merged, whatever brought it back to work
  if (older.issue.state === 'closed' || older.issue.watch > 0) return null
  const old = releaseBump(older)
  if (!old || old.pkg !== bump.pkg || compareVersions(old.version, bump.version) >= 0) return null
  const signals = await stores.leads.signalsOf(id, MAX_SIGNALS)
  if (signals.length >= MAX_SIGNALS || signals.some((signal) => signal.source !== newer.source)) return null
  const worktrees = new Set<string>()
  for (let attempt = 1; attempt <= older.issue.attempt; attempt++) {
    const path = (await stores.leads.attempt(id, attempt))?.worktreePath
    if (path) worktrees.add(path)
  }
  // merged but not shipped yet: the lead still has its deploy to do
  if (await stores.capacity.mergedFrom([...worktrees])) return null
  return { id, attempt: older.issue.attempt, worktrees: [...worktrees] }
}

/** Of the candidates, those whose landing does not hold a merge window now; one that cannot be told is left out. */
async function outsideWindow(window: MergeWindowHolder, candidates: readonly Candidate[]): Promise<Candidate[]> {
  const free: Candidate[] = []
  for (const one of candidates) {
    if (one.worktrees.length > 0) {
      const held = await window.holding(one.worktrees)
      if (!held.ok)
        reportLine('warn', `bump replace keeps ${one.id}: the merge window could not be read`, 'bump.window_unread', {
          issue: one.id,
          ...kindAttrs(held.error),
        })
      if (!held.ok || held.value) continue
    }
    free.push(one)
  }
  return free
}

/**
 * A release files a new bump Issue per consumer: an older bump of the same package that the same release filed into the
 * same repo, with no one else's words on it, is cancelled and its dependents move to the new one, as `issue cancel --by`
 * does. A started one goes too, unless its landing holds the merge window now or its change is merged. Returns the Issues
 * it cancelled.
 */
export async function replaceOlderBumps(
  deps: Omit<PlanningDeps, 'uow'> & { uow: UnitOfWork<Stores>; window: MergeWindowHolder },
  by: IssueId,
): Promise<Result<IssueId[], IssueWriteError | PlanningError | PortError>> {
  const found = await deps.uow.run<Candidate[], never>(async (stores) => {
    const candidates: Candidate[] = []
    for (const row of await stores.reads.open()) {
      if (row.id === by) continue
      const one = await candidate(stores, by, row.id)
      if (one) candidates.push(one)
    }
    return ok(candidates)
  })
  if (!found.ok) return found
  const free = await outsideWindow(deps.window, found.value)
  if (free.length === 0) return ok([])
  return deps.uow.run<IssueId[], IssueWriteError | PlanningError>(async (stores) => {
    await stores.capacity.lock()
    const newer = await filedIssue(stores, by)
    const bump = newer && releaseBump(newer)
    if (!bump) return ok([])
    const replaced: IssueId[] = []
    for (const asked of free) {
      // read again: it may have landed, shipped, been noted or got a new lead since the window was asked
      const still = await candidate(stores, by, asked.id)
      if (!still || still.attempt !== asked.attempt) continue
      const reason = `superseded bump: Issue ${issueNumber(by)} bumps ${bump.pkg} to ${bump.version}`
      const cancelled = await cancelIn(stores.work, deps, {
        issueId: asked.id,
        reason,
        actor: 'factory',
        call: `bump-${issueNumber(by)}`,
      })
      if (!cancelled.ok) return err(cancelled.error)
      if (cancelled.value.event.result === 'refused') continue
      const moved = await supersedeIn(stores, deps, { issue: asked.id, by, reason, actor: 'factory' })
      if (!moved.ok) return err(moved.error)
      replaced.push(asked.id)
    }
    return ok(replaced)
  })
}
