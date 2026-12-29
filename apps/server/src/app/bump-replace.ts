import { releaseBumpOf, statedVersion } from '../domains/basalt/bumps.ts'
import type { LeadStore } from '../domains/leads/ports.ts'
import { holds } from '../domains/planning/chain.ts'
import type { Issue } from '../domains/work/issue.ts'
import { replay } from '../domains/work/machine.ts'
import { carriesWords, compareVersions } from '../kernel/bump-title.ts'
import { type IssueId, issueNumber } from '../kernel/ids.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import { cancelIn } from './issue-owner.ts'
import type { IssueWriteError } from './issues.ts'
import { addEdges, supersedeIn } from './planning-chain.ts'
import type { PlanningDeps, PlanningError, PlanningStores } from './planning-deps.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/** The most signals of an Issue looked at: one with this many or more was never a release's alone. */
const MAX_SIGNALS = 200

interface Filed {
  issue: Issue
  /** the signal source that filed it; null for any other filing */
  source: string | null
  /** someone noted or amended it under an actor of their own: the owner, his delegate, an agent or a member */
  touched: boolean
}

async function filedBump(stores: PlanningStores, id: IssueId) {
  const history = await stores.work.history(id)
  if (!history) return null
  const payload = history.find((event) => event.kind === 'filed')?.payload as
    | { filer?: { source?: string } }
    | undefined
  const filed: Filed = {
    issue: replay(id, history),
    source: payload?.filer?.source ?? null,
    touched: history.some(carriesWords),
  }
  const bump = releaseBumpOf(filed.issue.title, filed.source)
  return bump ? { ...filed, bump } : null
}

type Bump = NonNullable<Awaited<ReturnType<typeof filedBump>>>

type Stores = PlanningStores & { leads: LeadStore }

type Deps = Omit<PlanningDeps, 'uow'> & { uow: UnitOfWork<Stores> }

type Failure = IssueWriteError | PlanningError

/** A lead has had it, whether or not one is on it now. */
const started = (issue: Issue) => issue.attempt > 0

/** Another open bump of the same package in the same repo, not shipped yet. */
const samePending = (one: Bump, of: Bump) =>
  one.issue.repo === of.issue.repo &&
  one.bump.pkg === of.bump.pkg &&
  // shipped at least once: the change is merged, whatever brought it back to work
  one.issue.state !== 'closed' &&
  one.issue.watch === 0

/**
 * What the newer bump does about an older one: `replace` one no lead has started and only the release has words on,
 * `wait` for one a lead has started (finishing beats restarting), else nothing.
 */
async function olderBump(stores: Stores, newer: Bump, id: IssueId): Promise<'replace' | 'wait' | null> {
  const older = await filedBump(stores, id)
  if (!older || !samePending(older, newer) || compareVersions(older.bump.version, newer.bump.version) >= 0) return null
  if (started(older.issue)) return started(newer.issue) ? null : 'wait'
  if (older.touched) return null
  const signals = await stores.leads.signalsOf(id, MAX_SIGNALS)
  const own = signals.length < MAX_SIGNALS && signals.every((signal) => signal.source === newer.source)
  return own ? 'replace' : null
}

/** Cancels `issue`, which `by` makes needless, and moves its dependents there; false when the machine refused. */
async function retire(
  stores: Stores,
  deps: Deps,
  input: { issue: IssueId; by: IssueId; reason: string; call: string; done?: boolean },
): Promise<Result<boolean, Failure>> {
  const { issue, by, reason, call } = input
  const cancelled = await cancelIn(stores.work, deps, {
    issueId: issue,
    reason,
    actor: 'factory',
    call,
    ...(input.done ? { shippedElsewhere: true } : {}),
  })
  if (!cancelled.ok) return err(cancelled.error)
  if (cancelled.value.event.result === 'refused') return ok(false)
  const moved = await supersedeIn(stores, deps, { issue, by, reason, actor: 'factory' })
  return moved.ok ? ok(true) : err(moved.error)
}

/**
 * A release files a new bump Issue per consumer. An older bump of the same package that the same release filed into the
 * same repo is cancelled while no lead has started it and no one else has words on it, and its dependents move to the
 * new one, as `issue cancel --by` does. A started one is finished: the new bump waits for it. So a repo holds one bump at
 * work and one waiting. Returns the Issues it cancelled.
 */
export function replaceOlderBumps(deps: Deps, by: IssueId): Promise<Result<IssueId[], Failure | PortError>> {
  return deps.uow.run<IssueId[], Failure>(async (stores) => {
    if (!(await filedBump(stores, by))) return ok([])
    await stores.capacity.lock()
    const newer = await filedBump(stores, by)
    if (!newer || newer.issue.state === 'closed') return ok([])
    const { bump } = newer
    const replaced: IssueId[] = []
    for (const row of await stores.reads.open()) {
      if (row.id === by) continue
      const what = await olderBump(stores, newer, row.id)
      if (what === 'replace') {
        const reason = `superseded bump: Issue ${issueNumber(by)} bumps ${bump.pkg} to ${bump.version}`
        const gone = await retire(stores, deps, { issue: row.id, by, reason, call: `bump-${issueNumber(by)}` })
        if (!gone.ok) return err(gone.error)
        if (gone.value) replaced.push(row.id)
      }
      if (what === 'wait') {
        const reason = 'a newer release waits for the bump a lead is on'
        const added = await addEdges(stores, deps, by, [row.id], { actor: 'factory', source: 'verb', reason })
        // an older bump that itself waits for the newer one is left as it is: the other way round would never end
        if (!added.ok && added.error.kind !== 'cycle') return err(added.error)
      }
    }
    return ok(replaced)
  })
}

/**
 * The same rules over every open release bump, run at start: it catches a release whose replacement did not run (a
 * title the server could not yet read, a write that failed). Returns the Issues it cancelled.
 */
export async function replaceOpenBumps(deps: Deps): Promise<Result<IssueId[], Failure | PortError>> {
  const newest = await deps.uow.run<IssueId[], never>(async (stores) => {
    const found = new Map<string, Bump>()
    for (const row of await stores.reads.open()) {
      const one = await filedBump(stores, row.id)
      if (!one || one.issue.watch > 0) continue
      const place = JSON.stringify([one.issue.repo, one.bump.pkg])
      const held = found.get(place)
      if (!held || compareVersions(held.bump.version, one.bump.version) < 0) found.set(place, one)
    }
    return ok([...found.values()].map((one) => one.issue.id))
  })
  if (!newest.ok) return newest
  const replaced: IssueId[] = []
  for (const id of newest.value) {
    const one = await replaceOlderBumps(deps, id)
    if (!one.ok) return one
    replaced.push(...one.value)
  }
  return ok(replaced)
}

/**
 * A lead of a bump takes the newest version there is, and says which in its ship's result. The bumps waiting for it that
 * this covers are done by it: cancelled as shipped elsewhere. One a person or an agent has words on keeps its lead.
 */
export function closeCoveredBumps(
  deps: Deps,
  by: IssueId,
  result: string,
): Promise<Result<IssueId[], Failure | PortError>> {
  return deps.uow.run<IssueId[], Failure>(async (stores) => {
    const shipped = await filedBump(stores, by)
    const took = shipped && statedVersion(result, shipped.bump.pkg)
    if (!shipped || !took) return ok([])
    await stores.capacity.lock()
    const closed: IssueId[] = []
    for (const edge of await stores.planning.edges()) {
      if (edge.after !== by || !holds(edge)) continue
      const waiting = await filedBump(stores, edge.issue)
      if (!waiting || started(waiting.issue) || waiting.touched) continue
      const same = waiting.issue.repo === shipped.issue.repo && waiting.bump.pkg === shipped.bump.pkg
      if (!same || waiting.issue.state === 'closed' || compareVersions(waiting.bump.version, took) > 0) continue
      const reason = `done by Issue ${issueNumber(by)}: it took ${shipped.bump.pkg} ${took}`
      const call = `covered-${issueNumber(by)}`
      const gone = await retire(stores, deps, { issue: edge.issue, by, reason, call, done: true })
      if (!gone.ok) return err(gone.error)
      if (gone.value) closed.push(edge.issue)
    }
    return ok(closed)
  })
}
